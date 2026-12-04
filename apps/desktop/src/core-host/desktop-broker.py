"""Core-owned Computer-Use desktop helper (real Windows APIs; bounded JSON commands).

This helper is NOT agent code and never runs agent code: it executes fixed broker commands
supplied as JSON and answers each with one JSON line. It is spawned by the Core host's own
process, in isolated mode (-I), without a shell. Two process models, same command set:
  - one-shot (no arguments): the whole stdin is ONE command, one JSON line out, exit;
  - persistent ("--serve"): one command per stdin LINE, one JSON line out per command,
    echoing the caller's correlation "id"; the Core host keeps exactly one such process
    per Core session, sends one command at a time, and respawns it if it dies.
Agent subprocesses stay in the no-capability AppContainer (job-run.py) and never run this
helper.

Invariants (fail closed):
  - Input dispatching verifies the foreground window BEFORE any input is sent, inside the
    same command that dispatches it, so a focus race cannot redirect the input.
  - Click/keyboard coordinates must fall inside the authorized target window rect.
  - Clipboard is WRITE-ONLY: the paste op may place caller-supplied text on it for an
    immediate paste into the authorized window; nothing ever reads it back.
  - No network APIs are used.
  - Unknown ops are refused.
"""
import ctypes as c
import os
from ctypes import wintypes as w
import hashlib
import json
import struct
import subprocess
import sys
import threading
import time
import zlib

user = c.WinDLL("user32", use_last_error=True)
kernel = c.WinDLL("kernel32", use_last_error=True)
gdi = c.WinDLL("gdi32", use_last_error=True)

user.SendInput.argtypes = [w.UINT, c.c_void_p, c.c_int]
user.SendInput.restype = w.UINT
user.MapVirtualKeyW.argtypes = [w.UINT, w.UINT]
user.MapVirtualKeyW.restype = w.UINT
user.VkKeyScanW.argtypes = [c.c_wchar]
user.VkKeyScanW.restype = w.SHORT
kernel.GlobalAlloc.argtypes = [w.UINT, c.c_size_t]
kernel.GlobalAlloc.restype = c.c_void_p
kernel.GlobalLock.argtypes = [c.c_void_p]
kernel.GlobalLock.restype = c.c_void_p
kernel.GlobalUnlock.argtypes = [c.c_void_p]
kernel.GlobalFree.argtypes = [c.c_void_p]
user.SetClipboardData.argtypes = [w.UINT, c.c_void_p]
user.SetClipboardData.restype = c.c_void_p

# Physical-pixel coordinates regardless of the python manifest: the screen math and any
# ground-truth fixture must agree cell for cell. SetProcessDPIAware is a no-op when the
# executable manifest already opted into per-monitor awareness.
user.SetProcessDPIAware()

SW_RESTORE = 9
VK_MENU = 0x12
VK_ESCAPE = 0x1B
VK_CONTROL = 0x11
INPUT_MOUSE = 0
INPUT_KEYBOARD = 1
MOUSEEVENTF_MOVE = 0x0001
MOUSEEVENTF_LEFTDOWN = 0x0002
MOUSEEVENTF_LEFTUP = 0x0004
MOUSEEVENTF_RIGHTDOWN = 0x0008
MOUSEEVENTF_RIGHTUP = 0x0010
MOUSEEVENTF_ABSOLUTE = 0x8000
MOUSEEVENTF_WHEEL = 0x0800
MOUSEEVENTF_HWHEEL = 0x1000
KEYEVENTF_EXTENDEDKEY = 0x0001
KEYEVENTF_KEYUP = 0x0002
KEYEVENTF_UNICODE = 0x0004
MAPVK_VK_TO_VSC = 0
# Virtual keys Windows reports with the extended bit set (scan code is shared with a
# numpad twin; without KEYEVENTF_EXTENDEDKEY, browsers map the event to the numpad
# code and KeyboardEvent.code never becomes e.g. "ArrowLeft").
EXTENDED_VKS = {0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28,
                0x2C, 0x2D, 0x2E, 0x5B, 0x5C, 0x5D, 0x6F, 0x90, 0xA3, 0xA5}
SRCCOPY = 0x00CC0020
CAPTUREBLT = 0x40000000


class RECT(c.Structure):
    _fields_ = [("left", w.LONG), ("top", w.LONG), ("right", w.LONG), ("bottom", w.LONG)]


class POINT(c.Structure):
    _fields_ = [("x", w.LONG), ("y", w.LONG)]


class MOUSEINPUT(c.Structure):
    _fields_ = [("dx", w.LONG), ("dy", w.LONG), ("mouseData", w.DWORD), ("dwFlags", w.DWORD),
                ("time", w.DWORD), ("dwExtraInfo", c.POINTER(c.c_ulong))]


class KEYBDINPUT(c.Structure):
    _fields_ = [("wVk", w.WORD), ("wScan", w.WORD), ("dwFlags", w.DWORD), ("time", w.DWORD),
                ("dwExtraInfo", c.POINTER(c.c_ulong))]


class INPUTUNION(c.Union):
    _fields_ = [("mi", MOUSEINPUT), ("ki", KEYBDINPUT), ("padding", c.c_byte * 24)]


class INPUT(c.Structure):
    _fields_ = [("type", w.DWORD), ("union", INPUTUNION)]


def window_info(hwnd):
    user.GetWindowTextW.argtypes = [w.HWND, w.LPWSTR, c.c_int]
    user.GetClassNameW.argtypes = [w.HWND, w.LPWSTR, c.c_int]
    user.GetWindowThreadProcessId.argtypes = [w.HWND, c.POINTER(w.DWORD)]
    user.GetWindowRect.argtypes = [w.HWND, c.POINTER(RECT)]
    title = c.create_unicode_buffer(512)
    user.GetWindowTextW(hwnd, title, 512)
    cls = c.create_unicode_buffer(256)
    user.GetClassNameW(hwnd, cls, 256)
    pid = w.DWORD(0)
    user.GetWindowThreadProcessId(hwnd, c.byref(pid))
    rect = RECT()
    user.GetWindowRect(hwnd, c.byref(rect))
    return {"hwnd": int(hwnd), "pid": int(pid.value), "title": title.value, "class": cls.value,
            "rect": [int(rect.left), int(rect.top), int(rect.right), int(rect.bottom)]}


def enumerate_windows(limit):
    found = []

    @c.WINFUNCTYPE(c.c_int, w.HWND, w.LPARAM)
    def callback(hwnd, _lparam):
        if len(found) >= limit:
            return 0
        if not user.IsWindowVisible(hwnd):
            return 1
        info = window_info(hwnd)
        # Untitled windows are listed only when they are OWNED and enabled: dialogs some apps
        # show without a caption (a confirmation over a document frame), not stray tool windows.
        if (info["title"].strip() or info["class"] in ("ConsoleWindowClass", "PseudoConsoleWindow")
                or (user.GetWindow(hwnd, GW_OWNER) and user.IsWindowEnabled(hwnd))):
            found.append(info)
        return 1

    user.EnumWindows(callback, 0)
    return found


def foreground_info():
    return window_info(user.GetForegroundWindow())


GW_OWNER = 4
user.GetWindow.argtypes = [w.HWND, w.UINT]
user.GetWindow.restype = w.HWND
user.GetLastActivePopup.argtypes = [w.HWND]
user.GetLastActivePopup.restype = w.HWND
user.IsWindowEnabled.argtypes = [w.HWND]


def _owned_by(hwnd, root):
    """True when root is on hwnd's owner chain (dialogs owned by a frame, or by a dialog
    owned by it). Bounded walk; a broken chain is simply not ownership."""
    h = hwnd
    for _ in range(8):
        h = user.GetWindow(h, GW_OWNER)
        if not h:
            return False
        if int(h) == int(root):
            return True
    return False


def modal_state(hwnd):
    """Generic modal detection for one top-level window (no title lists), read-only.
    BLOCKED (strong signal): the window refuses input (IsWindowEnabled false), as Win32 modal
    dialogs make their owner. The dialog holding it is the window's last active popup when that
    is a different visible window; otherwise the enabled visible window it owns (owner chain);
    otherwise an enabled visible window of the same process. Nested modals are followed to the
    innermost enabled one.
    POPUP (weak signal): the window stays enabled but its last active popup is a different
    visible, enabled window it owns that holds the foreground. Toolkits that keep application
    modality themselves (LibreOffice VCL dialogs are SALSUBFRAME top-levels owned by the frame)
    look like this, and so does a non-modal tool window. The caller tells them apart by trying
    to focus the window: a modal popup takes the foreground back (FOCUS_REFUSED); a non-modal
    one does not."""
    if not user.IsWindow(hwnd):
        return {"ok": False, "error": "WINDOW_NOT_FOUND"}
    target = window_info(hwnd)
    target["enabled"] = bool(user.IsWindowEnabled(hwnd))
    windows = enumerate_windows(200)
    owned = []
    for info in windows:
        if info["hwnd"] != hwnd and _owned_by(info["hwnd"], hwnd):
            info["enabled"] = bool(user.IsWindowEnabled(info["hwnd"]))
            owned.append(info)
    last = user.GetLastActivePopup(hwnd)
    last = int(last) if last and int(last) != hwnd and user.IsWindowVisible(last) else None
    blocking, how = None, None
    if not target["enabled"]:
        if last:
            blocking, how = window_info(last), "last-active-popup"
        else:
            live = [o for o in owned if o["enabled"]]
            if live:
                blocking, how = live[0], "owner-chain"
            else:
                same = [i for i in windows if i["hwnd"] != hwnd and i["pid"] == target["pid"]
                        and user.IsWindowEnabled(i["hwnd"])]
                if same:
                    blocking, how = same[0], "same-process"
        for _ in range(4):
            if not blocking or user.IsWindowEnabled(blocking["hwnd"]):
                break
            inner = user.GetLastActivePopup(blocking["hwnd"])
            if not inner or int(inner) == blocking["hwnd"]:
                break
            blocking, how = window_info(int(inner)), how + "+nested"
        if blocking is not None:
            blocking["enabled"] = bool(user.IsWindowEnabled(blocking["hwnd"]))
    popup = None
    fg = int(user.GetForegroundWindow() or 0)
    if target["enabled"] and last and user.IsWindowEnabled(last) and _owned_by(last, hwnd):
        popup = window_info(last)
        popup["holdsForeground"] = fg == last
    return {"ok": True, "target": target, "blocked": not target["enabled"], "blocking": blocking,
            "detectedBy": how, "popup": popup, "owned": [{k: o[k] for k in ("hwnd", "title", "class", "enabled")} for o in owned[:12]],
            "foreground": fg}


PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
kernel.OpenProcess.argtypes = [w.DWORD, w.BOOL, w.DWORD]
kernel.OpenProcess.restype = w.HANDLE
kernel.QueryFullProcessImageNameW.argtypes = [w.HANDLE, w.DWORD, w.LPWSTR, c.POINTER(w.DWORD)]
kernel.CloseHandle.argtypes = [w.HANDLE]


def process_image(hwnd):
    """Executable path of the process owning one window (read-only)."""
    info = window_info(hwnd) if user.IsWindow(hwnd) else None
    if not info:
        return {"ok": False, "error": "WINDOW_NOT_FOUND"}
    handle = kernel.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, info["pid"])
    if not handle:
        return {"ok": False, "error": "PROCESS_OPEN_FAILED"}
    try:
        size = w.DWORD(1024)
        buf = c.create_unicode_buffer(1024)
        if not kernel.QueryFullProcessImageNameW(handle, 0, buf, c.byref(size)):
            return {"ok": False, "error": "PROCESS_IMAGE_FAILED"}
        return {"ok": True, "pid": info["pid"], "image": buf.value}
    finally:
        kernel.CloseHandle(handle)


def same_target(info, expect_hwnd, expect_title):
    if expect_hwnd is not None and int(expect_hwnd) == info["hwnd"]:
        return True
    if expect_title is not None and info["title"] == expect_title:
        return True
    return expect_hwnd is None and expect_title is None


SHELL_OVERLAY_TITLES = ("Start", "Search", "Windows Input Experience")


def dismiss_shell_overlay():
    """Transient shell overlays (Start menu, Search pane, Input Experience) are
    full-screen CoreWindows that hold the foreground and silently swallow the
    focus contract: SetForegroundWindow to any app window fails while one is
    up, and they reappear whenever a stray Windows-key press lands. Dismissing
    one with a single ESC tap is focus management aimed at the shell itself -
    the same class as the ALT-tap fallback in bring_to_front - never input to
    an application window. Returns True when an overlay was dismissed."""
    fg = user.GetForegroundWindow()
    if not fg:
        return False
    info = window_info(fg)
    if info["class"] != "Windows.UI.Core.CoreWindow" or info["title"] not in SHELL_OVERLAY_TITLES:
        return False
    user.keybd_event(VK_ESCAPE, 0, 0, 0)
    user.keybd_event(VK_ESCAPE, 0, KEYEVENTF_KEYUP, 0)
    time.sleep(0.18)
    return True


def bring_to_front(hwnd):
    """SetForegroundWindow from a non-input process is restricted. The documented unlock is
    AttachThreadInput with the current foreground thread; it injects NO synthetic keys, so
    the target never arms its menu bar and never swallows a leading keystroke. The classic
    ALT tap stays only as a fallback, with a CTRL tap to cancel any menu mode it armed.
    A window that already IS the (non-minimized) foreground window needs no change at all:
    return at once instead of paying the restore/attach settle sleeps on every action."""
    if int(user.GetForegroundWindow() or 0) == int(hwnd) and not user.IsIconic(hwnd):
        return True
    dismiss_shell_overlay()
    user.ShowWindow(hwnd, SW_RESTORE)
    time.sleep(0.04)
    fg = user.GetForegroundWindow()
    fg_thread = user.GetWindowThreadProcessId(fg, None) if fg else 0
    this_thread = kernel.GetCurrentThreadId()
    attached = False
    if fg and fg_thread and fg_thread != this_thread:
        attached = bool(user.AttachThreadInput(this_thread, fg_thread, True))
    ok = bool(user.SetForegroundWindow(hwnd))
    if attached:
        user.AttachThreadInput(this_thread, fg_thread, False)
    if not ok:
        user.keybd_event(VK_MENU, 0, 0, 0)
        ok = bool(user.SetForegroundWindow(hwnd))
        user.keybd_event(VK_MENU, 0, KEYEVENTF_KEYUP, 0)
        time.sleep(0.15)
        user.keybd_event(VK_CONTROL, 0, 0, 0)
        user.keybd_event(VK_CONTROL, 0, KEYEVENTF_KEYUP, 0)
    time.sleep(0.12)
    return ok


def verify_foreground(expect_hwnd, expect_title):
    info = foreground_info()
    if same_target(info, expect_hwnd, expect_title):
        return info
    return None


def virtual_screen():
    # SM_XVIRTUALSCREEN(76), SM_YVIRTUALSCREEN(77), SM_CXVIRTUALSCREEN(78), SM_CYVIRTUALSCREEN(79)
    return (user.GetSystemMetrics(76), user.GetSystemMetrics(77),
            user.GetSystemMetrics(78), user.GetSystemMetrics(79))


def normalize_point(x, y):
    """MOUSEEVENTF_ABSOLUTE takes 0..65535 coordinates across the whole virtual
    screen, never pixels: convert the screen point once, right here."""
    vx, vy, vw, vh = virtual_screen()
    if vw <= 1 or vh <= 1:
        return max(0, min(65535, int(x))), max(0, min(65535, int(y)))
    nx = (int(x) - vx) * 65536 // (vw - 1)
    ny = (int(y) - vy) * 65536 // (vh - 1)
    return max(0, min(65535, nx)), max(0, min(65535, ny))


def send_mouse(action, x, y):
    def flag_pair(a):
        return {"click": (MOUSEEVENTF_LEFTDOWN | MOUSEEVENTF_LEFTUP),
                "right": (MOUSEEVENTF_RIGHTDOWN | MOUSEEVENTF_RIGHTUP),
                "dblclick": (MOUSEEVENTF_LEFTDOWN | MOUSEEVENTF_LEFTUP)}.get(a)

    def mouse_event(flags, data=0):
        nx, ny = normalize_point(x, y)
        rec = INPUT(); rec.type = INPUT_MOUSE
        rec.union.mi = MOUSEINPUT(nx, ny, data, flags, 0, None)
        arr = (INPUT * 1)(rec)
        if not user.SendInput(1, arr, c.sizeof(INPUT)):
            return False
        return True

    if action == "move":
        return mouse_event(MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE)
    if action == "wheel":
        return mouse_event(MOUSEEVENTF_WHEEL | MOUSEEVENTF_ABSOLUTE, int(y) * 120)
    if action == "hwheel":
        return mouse_event(MOUSEEVENTF_HWHEEL | MOUSEEVENTF_ABSOLUTE, int(y) * 120)
    if action in ("down", "up"):
        flag = MOUSEEVENTF_LEFTDOWN if action == "down" else MOUSEEVENTF_LEFTUP
        return mouse_event(flag | MOUSEEVENTF_ABSOLUTE)
    if action in ("click", "right", "dblclick"):
        flags = flag_pair(action)
        half = MOUSEEVENTF_LEFTDOWN if action != "right" else MOUSEEVENTF_RIGHTDOWN
        halfup = MOUSEEVENTF_LEFTUP if action != "right" else MOUSEEVENTF_RIGHTUP
        if action == "dblclick":
            for _ in range(2):
                if not mouse_event(half | MOUSEEVENTF_ABSOLUTE) or not mouse_event(halfup | MOUSEEVENTF_ABSOLUTE):
                    return False
                time.sleep(0.02)
            return True
        return mouse_event(half | MOUSEEVENTF_ABSOLUTE) and mouse_event(halfup | MOUSEEVENTF_ABSOLUTE)
    raise ValueError("action")


def send_wheel(delta, horizontal=False):
    flags = MOUSEEVENTF_HWHEEL if horizontal else MOUSEEVENTF_WHEEL
    rec = INPUT(); rec.type = INPUT_MOUSE
    rec.union.mi = MOUSEINPUT(0, 0, int(delta) * 120, flags, 0, None)
    return bool(user.SendInput(1, (INPUT * 1)(rec), c.sizeof(INPUT)))


def _key_input(vk, up=False):
    """One KEYBDINPUT carrying the key's real scan code (MapVirtualKey) and, for
    extended keys, KEYEVENTF_EXTENDEDKEY - the pair a physical keyboard produces,
    which is what browsers translate into KeyboardEvent.code."""
    rec = INPUT(); rec.type = INPUT_KEYBOARD
    flags = KEYEVENTF_KEYUP if up else 0
    if int(vk) in EXTENDED_VKS:
        flags |= KEYEVENTF_EXTENDEDKEY
    rec.union.ki = KEYBDINPUT(int(vk), int(user.MapVirtualKeyW(int(vk), MAPVK_VK_TO_VSC)), flags, 0, None)
    return rec


def _send_key(vk, up=False):
    return bool(user.SendInput(1, (INPUT * 1)(_key_input(vk, up)), c.sizeof(INPUT)))


def send_key(vk):
    return _send_key(vk) and _send_key(vk, True)


def _send_unicode_char(ch):
    for down in (0, KEYEVENTF_KEYUP):
        rec = INPUT(); rec.type = INPUT_KEYBOARD
        rec.union.ki = KEYBDINPUT(0, ord(ch), KEYEVENTF_UNICODE | down, 0, None)
        if not user.SendInput(1, (INPUT * 1)(rec), c.sizeof(INPUT)):
            return False
    return True



UIA_HELPER_CANDIDATES = [
    os.environ.get("CU_UIA_HELPER") or "",
    os.path.join(os.path.dirname(os.path.abspath(__file__)), "uia-helper", "UiaHelper.exe"),
]  # env override or the helper shipped beside this broker only; no machine-specific paths


UIA_TIMEOUT_S = 30
UIA_HANDSHAKE_S = 5
_uia = {"proc": None, "spawns": 0, "legacy": set()}


def _uia_stop():
    proc, _uia["proc"] = _uia["proc"], None
    if proc is not None:
        try:
            proc.kill()
        except Exception:
            pass


def _uia_line(proc, request, timeout):
    """One request line to the persistent helper; its answer line, or None on timeout/EOF."""
    proc.stdin.write((json.dumps(request) + "\n").encode("utf-8"))
    proc.stdin.flush()
    got = []
    reader = threading.Thread(target=lambda: got.append(proc.stdout.readline()), daemon=True)
    reader.start()
    reader.join(timeout)
    if reader.is_alive():
        return None
    line = got[0].decode("utf-8", "replace").strip() if got else ""
    return line or None


def _uia_one_shot(exe, request):
    # Original per-call process model; used only for a helper binary that predates
    # "--serve" (e.g. an older bench build), which would otherwise block reading stdin.
    proc = subprocess.run([exe], input=json.dumps(request).encode("utf-8"),
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=UIA_TIMEOUT_S)
    line = proc.stdout.decode("utf-8", "replace").strip().splitlines()
    if not line:
        return {"ok": False, "error": "UIA_HELPER_NO_OUTPUT"}
    return json.loads(line[-1])


def run_uia(request):
    # UI Automation channel: structured element tree + pattern actions via a
    # small compiled helper (source: uia-helper/UiaHelper.cs in this repo).
    # The helper runs as ONE long-lived "--serve" child of this broker process
    # (one request line in, one JSON line out), so the .NET/COM cold start is
    # paid once per broker lifetime instead of once per call. A dead or hung
    # helper is killed and transparently respawned on the next request. A fresh
    # helper must answer a handshake line first; a binary that cannot (built
    # before "--serve" existed) is remembered and driven one-shot as before.
    # Returns the helper's parsed JSON, or an error dict.
    exe = next((p for p in UIA_HELPER_CANDIDATES if p and os.path.exists(p)), None)
    if exe is None:
        return {"ok": False, "error": "UIA_HELPER_MISSING"}
    try:
        if exe in _uia["legacy"]:
            result = _uia_one_shot(exe, request)
            result["uiaMode"] = "one-shot"
            return result
        proc = _uia["proc"]
        if proc is None or proc.poll() is not None:
            proc = subprocess.Popen([exe, "--serve"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                    stderr=subprocess.DEVNULL, creationflags=0x08000000)
            _uia["proc"] = proc
            _uia["spawns"] += 1
            if _uia_line(proc, {"mode": "tree", "hwnd": 0}, UIA_HANDSHAKE_S) is None:
                _uia_stop()
                _uia["legacy"].add(exe)
                result = _uia_one_shot(exe, request)
                result["uiaMode"] = "one-shot"
                return result
        line = _uia_line(proc, request, UIA_TIMEOUT_S)
        if line is None:
            _uia_stop()
            return {"ok": False, "error": "UIA_HELPER_TIMEOUT_OR_NO_OUTPUT"}
        result = json.loads(line)
        result["uiaSpawns"] = _uia["spawns"]
        return result
    except Exception as error:
        _uia_stop()
        return {"ok": False, "error": "UIA_HELPER_FAILED:" + type(error).__name__}


def set_clipboard_text(text):
    # WRITE-ONLY clipboard placement for the paste op: the text is supplied by
    # the caller (never read from anywhere) and consumed immediately by a
    # Ctrl+V into the authorized window. No code path reads the clipboard.
    data = (text + "\0").encode("utf-16-le")
    CF_UNICODETEXT = 13
    GMEM_MOVEABLE = 0x0002
    if not user.OpenClipboard(None):
        return False
    try:
        user.EmptyClipboard()
        handle = kernel.GlobalAlloc(GMEM_MOVEABLE, len(data))
        if not handle:
            return False
        ptr = kernel.GlobalLock(handle)
        if not ptr:
            kernel.GlobalFree(handle)
            return False
        c.memmove(ptr, data, len(data))
        kernel.GlobalUnlock(handle)
        if not user.SetClipboardData(CF_UNICODETEXT, handle):
            kernel.GlobalFree(handle)
            return False
        return True
    finally:
        user.CloseClipboard()


def send_text(text):
    """Type text as real key events whenever the active layout maps the character
    to a plain or Shift-only key (VkKeyScan): browsers then see the true
    KeyboardEvent.code ("Digit2", "KeyA") instead of a code-less Unicode event,
    which canvas/DOM field handlers rely on. Characters needing Ctrl/Alt combos
    or with no layout mapping keep the Unicode path."""
    sent = 0
    for ch in text:
        if ch in ("\r", "\n"):
            ok = send_key(0x0D)
        elif ch == "\t":
            ok = send_key(0x09)
        else:
            raw = user.VkKeyScanW(ch) & 0xFFFF
            vk, shift_state = raw & 0xFF, (raw >> 8) & 0xFF
            if raw == 0xFFFF or vk == 0xFF or (shift_state & ~1):
                ok = _send_unicode_char(ch)
            elif shift_state & 1:
                ok = _send_key(0x10) and send_key(vk) and _send_key(0x10, True)
            else:
                ok = send_key(vk)
        if not ok:
            return sent
        sent += 1
        time.sleep(0.004)
    return sent


MODIFIERS = {"ctrl": 0x11, "alt": 0x12, "shift": 0x10, "win": 0x5B}


def send_hotkey(vk, mods):
    held = []
    for name, vkmod in MODIFIERS.items():
        if mods.get(name):
            _send_key(vkmod); held.append(vkmod)
    time.sleep(0.03)
    send_key(int(vk))
    time.sleep(0.03)
    for vkmod in reversed(held):
        _send_key(vkmod, True)
    return True


def capture(path, hwnd=None, region=None, max_dim=None):
    """Capture pixels visible on the desktop, optionally limited to one window rect.
    Some packaged/WinUI apps return black from GetWindowDC, so use the desktop DC and
    the exact authorized window bounds instead. Analysis remains a bounded luminance map."""
    if hwnd:
        rect = RECT(); user.GetWindowRect(hwnd, c.byref(rect))
        base_left, base_top = rect.left, rect.top
        width, height = rect.right - rect.left, rect.bottom - rect.top
    else:
        base_left, base_top = 0, 0
        width, height = user.GetSystemMetrics(0), user.GetSystemMetrics(1)
    if region:
        rl, rt, rw, rh = region
        src_left, src_top = base_left + int(rl), base_top + int(rt)
        width, height = int(rw), int(rh)
    else:
        src_left, src_top = base_left, base_top
    width, height = max(1, min(width, 5120)), max(1, min(height, 2880))
    # GetDC(0) captures only the selected rectangle below; it never writes the full desktop
    # when hwnd identifies a window. Pixels outside that exact target remain unread.
    hdc = user.GetDC(0)
    mem = gdi.CreateCompatibleDC(hdc)
    bmp = gdi.CreateCompatibleBitmap(hdc, width, height)
    old = gdi.SelectObject(mem, bmp)
    if not gdi.BitBlt(mem, 0, 0, width, height, hdc, src_left, src_top, SRCCOPY | CAPTUREBLT):
        return None
    class BMIHEADER(c.Structure):
        _fields_ = [("biSize", w.DWORD), ("biWidth", w.LONG), ("biHeight", w.LONG), ("biPlanes", w.WORD),
                    ("biBitCount", w.WORD), ("biCompression", w.DWORD), ("biSizeImage", w.DWORD),
                    ("biXPelsPerMeter", w.LONG), ("biYPelsPerMeter", w.LONG),
                    ("biClrUsed", w.DWORD), ("biClrImportant", w.DWORD)]
    bmi = BMIHEADER()
    c.memset(c.byref(bmi), 0, c.sizeof(BMIHEADER))
    bmi.biSize = c.sizeof(BMIHEADER); bmi.biWidth = width; bmi.biHeight = -height
    bmi.biPlanes = 1; bmi.biBitCount = 32; bmi.biCompression = 0
    row_bytes = width * 4
    buf = (c.c_ubyte * (row_bytes * height))()
    gdi.GetDIBits(mem, bmp, 0, height, buf, c.byref(bmi), 0)
    # BGRA -> RGBA rows for the PNG; a coarse luminance grid for deterministic change checks.
    ink_grid, cols_n, rows_n = [], 48, 27
    for gy in range(rows_n):
        line = []
        for gx in range(cols_n):
            px = int((gy + 0.5) / rows_n * height) * row_bytes + int((gx + 0.5) / cols_n * width) * 4
            b, g_, r = buf[px], buf[px + 1], buf[px + 2]
            line.append((r * 299 + g_ * 587 + b * 114) // 1000)
        ink_grid.append(line)
    png_rows = []
    for y in range(height):
        row = buf[y * row_bytes:(y + 1) * row_bytes]
        rgba = bytearray(row_bytes)
        rgba[0::4], rgba[1::4], rgba[2::4], rgba[3::4] = row[2::4], row[1::4], row[0::4], b"\xff" * width
        png_rows.append(bytes(rgba))
    # Optional stride downscale of the DELIVERED image only (fast perception for
    # real-time loops): the ink grid above always comes from native-resolution
    # pixels, so deterministic verification is unaffected. Scale is reported so
    # callers can map image coordinates back to screen coordinates.
    scale = 1
    if isinstance(max_dim, int) and not isinstance(max_dim, bool) and max_dim >= 64 and max(width, height) > max_dim:
        factor = (max(width, height) + max_dim - 1) // max_dim
        if factor > 1:
            small = []
            for row in png_rows[::factor]:
                chans = [row[ch::4][::factor] for ch in range(4)]
                out_row = bytearray(len(chans[0]) * 4)
                for ch in range(4):
                    out_row[ch::4] = chans[ch]
                small.append(bytes(out_row))
            png_rows = small
            # Declared dims must match the sliced rows exactly: slicing yields
            # ceil(dim/factor) rows/pixels, floor division would corrupt the PNG.
            height = len(png_rows)
            width = (len(png_rows[0]) // 4) if png_rows else width
            scale = factor

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    raw = b"".join(b"\x00" + row for row in png_rows)
    with open(path, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw, 6)) + chunk(b"IEND", b""))
    gdi.SelectObject(mem, old); gdi.DeleteObject(bmp); gdi.DeleteDC(mem); user.ReleaseDC(0, hdc)
    digest = hashlib.sha256(open(path, "rb").read()).hexdigest()
    flat = [value for line in ink_grid for value in line]
    return {"path": path, "width": int(width), "height": int(height), "sha256": digest,
            "ink": flat, "mean": sum(flat) // max(1, len(flat)), "scale": scale}


HALFTONE = 4
INK_COLS, INK_ROWS = 160, 90


def ink_grid(hwnd):
    """Verification-only luminance grid of one window: the window rect is
    area-averaged (GDI HALFTONE StretchBlt) into INK_COLS x INK_ROWS blocks, so
    a change anywhere inside a block moves that block's mean - unlike the
    observe capture's 48x27 single-pixel samples, which a 2-px cell cursor or
    a short typed word slips between. No PNG is encoded and nothing is written
    to disk; only the bounded grid and its hash are returned."""
    rect = RECT(); user.GetWindowRect(hwnd, c.byref(rect))
    width, height = rect.right - rect.left, rect.bottom - rect.top
    if width < 1 or height < 1:
        return None
    hdc = user.GetDC(0)
    mem = gdi.CreateCompatibleDC(hdc)
    bmp = gdi.CreateCompatibleBitmap(hdc, INK_COLS, INK_ROWS)
    old = gdi.SelectObject(mem, bmp)
    try:
        gdi.SetStretchBltMode(mem, HALFTONE)
        gdi.SetBrushOrgEx(mem, 0, 0, None)
        if not gdi.StretchBlt(mem, 0, 0, INK_COLS, INK_ROWS, hdc, rect.left, rect.top, width, height,
                              SRCCOPY | CAPTUREBLT):
            return None
        class BMIHEADER(c.Structure):
            _fields_ = [("biSize", w.DWORD), ("biWidth", w.LONG), ("biHeight", w.LONG), ("biPlanes", w.WORD),
                        ("biBitCount", w.WORD), ("biCompression", w.DWORD), ("biSizeImage", w.DWORD),
                        ("biXPelsPerMeter", w.LONG), ("biYPelsPerMeter", w.LONG),
                        ("biClrUsed", w.DWORD), ("biClrImportant", w.DWORD)]
        bmi = BMIHEADER()
        c.memset(c.byref(bmi), 0, c.sizeof(BMIHEADER))
        bmi.biSize = c.sizeof(BMIHEADER); bmi.biWidth = INK_COLS; bmi.biHeight = -INK_ROWS
        bmi.biPlanes = 1; bmi.biBitCount = 32; bmi.biCompression = 0
        buf = (c.c_ubyte * (INK_COLS * INK_ROWS * 4))()
        gdi.GetDIBits(mem, bmp, 0, INK_ROWS, buf, c.byref(bmi), 0)
        raw = bytes(buf)
    finally:
        gdi.SelectObject(mem, old); gdi.DeleteObject(bmp); gdi.DeleteDC(mem); user.ReleaseDC(0, hdc)
    ink = [(raw[i + 2] * 299 + raw[i + 1] * 587 + raw[i] * 114) // 1000 for i in range(0, len(raw), 4)]
    return {"ink": ink, "cols": INK_COLS, "rows": INK_ROWS,
            "rect": [int(rect.left), int(rect.top), int(rect.right), int(rect.bottom)],
            "hash": hashlib.sha256(bytes(ink)).hexdigest()[:32]}


def point_in_rect(rect, x, y):
    l, t, r, b = rect
    return l <= int(x) < r and t <= int(y) < b


UOI_NAME = 2
DESKTOP_READOBJECTS = 0x0001
user.GetProcessWindowStation.restype = c.c_void_p
user.GetUserObjectInformationW.argtypes = [c.c_void_p, c.c_int, c.c_void_p, w.DWORD, c.POINTER(w.DWORD)]
user.OpenInputDesktop.restype = c.c_void_p
user.OpenInputDesktop.argtypes = [w.DWORD, w.BOOL, w.DWORD]
user.CloseDesktop.argtypes = [c.c_void_p]


def _object_name(handle):
    if not handle:
        return None
    buf = c.create_unicode_buffer(256)
    needed = w.DWORD(0)
    if not user.GetUserObjectInformationW(handle, UOI_NAME, buf, c.sizeof(buf), c.byref(needed)):
        return None
    return buf.value


def desktop_status():
    """Whether this process can actually see and drive the user's desktop: an interactive
    session (not Session 0), the interactive window station WinSta0, and an input desktop
    this process may open that is the normal "Default" desktop (not the lock/UAC desktop)."""
    session = w.DWORD(0xFFFFFFFF)
    if not kernel.ProcessIdToSessionId(kernel.GetCurrentProcessId(), c.byref(session)):
        session = None
    else:
        session = int(session.value)
    station = _object_name(user.GetProcessWindowStation())
    handle = user.OpenInputDesktop(0, False, DESKTOP_READOBJECTS)
    input_desktop = _object_name(handle)
    if handle:
        user.CloseDesktop(handle)
    reason = None
    if session == 0:
        reason = "SESSION_0"
    elif (station or "").lower() != "winsta0":
        reason = "NON_INTERACTIVE_WINDOW_STATION"
    elif input_desktop is None:
        reason = "INPUT_DESKTOP_INACCESSIBLE"
    elif input_desktop.lower() != "default":
        reason = "INPUT_DESKTOP_NOT_DEFAULT"
    return {"desktop": reason is None, "session": session, "station": station,
            "inputDesktop": input_desktop, "reason": reason}


def handle(command):
    """Execute ONE bounded broker command and return its JSON-able result dict."""
    op = command.get("op")
    try:
        if op == "hello":
            return {"ok": True, **desktop_status(),
                    "screen": [user.GetSystemMetrics(0), user.GetSystemMetrics(1)]}
        elif op == "windows":
            return {"ok": True, "windows": enumerate_windows(min(200, int(command.get("limit", 60)))),
                    "desktop": desktop_status()}
        elif op == "foreground":
            return {"ok": True, "foreground": foreground_info()}
        elif op == "modal_state":
            return modal_state(int(command["hwnd"]))
        elif op == "process_image":
            return process_image(int(command["hwnd"]))
        elif op == "focus":
            hwnd = int(command["hwnd"])
            bring_to_front(hwnd)
            info = foreground_info()
            if info["hwnd"] != hwnd:
                return {"ok": False, "error": "FOCUS_REFUSED", "foreground": info}
            return {"ok": True, "foreground": info}
        elif op == "mouse":
            expect_hwnd = command.get("expect_hwnd")
            expect_title = command.get("expect_title")
            action = command["action"]; x, y = command.get("x"), command.get("y")
            cancel_flag = command.get("cancel_flag")
            def cancel_requested():
                return isinstance(cancel_flag, str) and os.path.isfile(cancel_flag)
            if cancel_requested():
                return {"ok": False, "error": "DESKTOP_CANCELLED"}
            if not isinstance(x, int) or isinstance(x, bool) or not isinstance(y, int) or isinstance(y, bool):
                return {"ok": False, "error": "POINT_REQUIRED"}
            if action == "wheel" and (not isinstance(command.get("delta", 1), int) or isinstance(command.get("delta", 1), bool) or abs(command.get("delta", 1)) > 100):
                return {"ok": False, "error": "WHEEL_DELTA_INVALID"}
            rect = None
            if expect_hwnd is not None:
                rect = window_info(int(expect_hwnd))["rect"]
                if not point_in_rect(rect, x, y):
                    return {"ok": False, "error": "POINT_OUTSIDE_TARGET",
                                      "target_rect": rect}
                if action == "drag":
                    end_x, end_y = command.get("end_x"), command.get("end_y")
                    if (not isinstance(end_x, int) or isinstance(end_x, bool) or
                            not isinstance(end_y, int) or isinstance(end_y, bool)):
                        return {"ok": False, "error": "POINT_REQUIRED"}
                    if not point_in_rect(rect, end_x, end_y):
                        return {"ok": False, "error": "POINT_OUTSIDE_TARGET",
                                          "target_rect": rect}
                if action == "path":
                    points = command.get("points")
                    if not isinstance(points, list) or len(points) < 2 or len(points) > 128 or any(
                            not isinstance(p, list) or len(p) != 2 or
                            any(not isinstance(v, int) or isinstance(v, bool) for v in p) for p in points):
                        return {"ok": False, "error": "PATH_INVALID"}
                    if not any(a != b for a, b in zip(points, points[1:])):
                        return {"ok": False, "error": "PATH_INVALID"}
                    if any(not point_in_rect(rect, p[0], p[1]) for p in points):
                        return {"ok": False, "error": "POINT_OUTSIDE_TARGET",
                                          "target_rect": rect}
            fg = verify_foreground(expect_hwnd, expect_title)
            if fg is None:
                return {"ok": False, "error": "FOREGROUND_MISMATCH",
                                  "foreground": foreground_info()}
            if action == "wheel":
                if not user.SetCursorPos(int(x), int(y)):
                    return {"ok": False, "error": "CURSOR_MOVE_FAILED"}
                sent = send_wheel(command.get("delta", 1), command.get("horizontal") is True)
            elif action == "hwheel":
                if not user.SetCursorPos(int(x), int(y)):
                    return {"ok": False, "error": "CURSOR_MOVE_FAILED"}
                sent = send_wheel(command.get("delta", 1), True)
            elif action == "drag":
                end_x, end_y = int(command["end_x"]), int(command["end_y"])
                if not user.SetCursorPos(int(x), int(y)):
                    return {"ok": False, "error": "CURSOR_MOVE_FAILED"}
                down = False
                sent = True
                last_x, last_y = int(x), int(y)
                try:
                    down = send_mouse("down", last_x, last_y)
                    sent = down
                    distance = max(abs(end_x - int(x)), abs(end_y - int(y)))
                    steps = max(2, min(60, (distance + 23) // 24))
                    for step in range(1, steps + 1):
                        if not down or cancel_requested() or verify_foreground(expect_hwnd, expect_title) is None:
                            sent = False; break
                        last_x = round(int(x) + (end_x - int(x)) * step / steps)
                        last_y = round(int(y) + (end_y - int(y)) * step / steps)
                        if not send_mouse("move", last_x, last_y):
                            sent = False; break
                        time.sleep(0.008)
                finally:
                    if down:
                        sent = bool(send_mouse("up", last_x, last_y)) and sent
            elif action == "path":
                points = command["points"]
                duration_ms = command.get("duration_ms", 500)
                if not isinstance(duration_ms, int) or isinstance(duration_ms, bool) or not 0 <= duration_ms <= 5000:
                    return {"ok": False, "error": "DURATION_INVALID"}
                first_x, first_y = points[0]
                if not user.SetCursorPos(int(first_x), int(first_y)):
                    return {"ok": False, "error": "CURSOR_MOVE_FAILED"}
                down = False
                sent = True
                last_x, last_y = int(first_x), int(first_y)
                segments = [(a, b, max(abs(b[0] - a[0]), abs(b[1] - a[1]))) for a, b in zip(points, points[1:])]
                total_distance = sum(segment for _, _, segment in segments)
                steps = max(len(points) - 1, min(120, max(2, (total_distance + 15) // 16)))
                interval = duration_ms / 1000 / steps if steps else 0
                try:
                    down = send_mouse("down", last_x, last_y)
                    sent = down
                    for step in range(1, steps + 1):
                        if not down or cancel_requested() or verify_foreground(expect_hwnd, expect_title) is None:
                            sent = False; break
                        distance = step / steps * total_distance
                        walked = 0
                        for a, b, segment in segments:
                            if walked + segment >= distance or (a, b, segment) == segments[-1]:
                                local = 1 if segment == 0 else max(0, min(1, (distance - walked) / segment))
                                last_x = round(a[0] + (b[0] - a[0]) * local)
                                last_y = round(a[1] + (b[1] - a[1]) * local)
                                break
                            walked += segment
                        if not send_mouse("move", last_x, last_y):
                            sent = False; break
                        if interval > 0: time.sleep(interval)
                finally:
                    if down:
                        sent = bool(send_mouse("up", last_x, last_y)) and sent
            else:
                if not user.SetCursorPos(int(x), int(y)):
                    return {"ok": False, "error": "CURSOR_MOVE_FAILED"}
                sent = send_mouse(action, x, y)
            time.sleep(0.06)
            cursor = POINT(); user.GetCursorPos(c.byref(cursor))
            return {"ok": True, "sent": bool(sent), "cursor": [cursor.x, cursor.y],
                              "foreground": foreground_info(), "target_rect": rect}
        elif op == "type":
            fg = verify_foreground(command.get("expect_hwnd"), command.get("expect_title"))
            if fg is None:
                return {"ok": False, "error": "FOREGROUND_MISMATCH",
                                  "foreground": foreground_info()}
            text = str(command.get("text", ""))[:2000]
            typed = send_text(text)
            # sent: every character went out (a refused SendInput stops send_text early).
            return {"ok": True, "sent": typed == len(text), "typed": typed, "foreground": foreground_info()}
        elif op == "paste":
            # Composite range fill: anchor-click inside the authorized window,
            # place caller-supplied text on the (write-only) clipboard, then
            # Ctrl+V. One call fills a whole block (e.g. a TSV range in a
            # spreadsheet) the way a human pasting a copied block would.
            expect_hwnd = command.get("expect_hwnd")
            expect_title = command.get("expect_title")
            x, y = command.get("x"), command.get("y")
            if not isinstance(x, int) or isinstance(x, bool) or not isinstance(y, int) or isinstance(y, bool):
                return {"ok": False, "error": "POINT_REQUIRED"}
            if expect_hwnd is None:
                return {"ok": False, "error": "POINT_OUTSIDE_TARGET"}
            rect = window_info(int(expect_hwnd))["rect"]
            if not point_in_rect(rect, x, y):
                return {"ok": False, "error": "POINT_OUTSIDE_TARGET",
                                  "target_rect": rect}
            fg = verify_foreground(expect_hwnd, expect_title)
            if fg is None:
                return {"ok": False, "error": "FOREGROUND_MISMATCH",
                                  "foreground": foreground_info()}
            text = str(command.get("text", ""))[:20000]
            if not user.SetCursorPos(int(x), int(y)):
                return {"ok": False, "error": "CURSOR_MOVE_FAILED"}
            # From here on input may already have reached the window: every failure says so
            # (partial_input), so Core reports it as dispatched and never retries it blind.
            if not send_mouse("click", x, y):
                return {"ok": False, "error": "DISPATCH_FAILED", "partial_input": True}
            time.sleep(0.12)
            if command.get("select_all") is True:
                # Replace the field's content (a file-name box pre-filled by the dialog)
                # instead of inserting at the click point.
                send_hotkey(0x41, {"ctrl": True})
                time.sleep(0.05)
            if not set_clipboard_text(text):
                return {"ok": False, "error": "CLIPBOARD_SET_FAILED", "partial_input": True}
            time.sleep(0.05)
            if not send_hotkey(0x56, {"ctrl": True}):
                return {"ok": False, "error": "DISPATCH_FAILED", "partial_input": True}
            time.sleep(0.25)
            cursor = POINT(); user.GetCursorPos(c.byref(cursor))
            return {"ok": True, "sent": True, "pasted_chars": len(text),
                              "cursor": [cursor.x, cursor.y],
                              "foreground": foreground_info()}
        elif op == "hotkey":
            fg = verify_foreground(command.get("expect_hwnd"), command.get("expect_title"))
            if fg is None:
                return {"ok": False, "error": "FOREGROUND_MISMATCH",
                                  "foreground": foreground_info()}
            sent = send_hotkey(int(command["vk"]), command.get("modifiers") or {})
            return {"ok": True, "sent": bool(sent), "foreground": foreground_info()}
        elif op == "setfield":
            # Composite field entry for small dialog inputs: focus the field,
            # select its current content, type the replacement as real key
            # events, commit the way the dialog expects, then read back a tight
            # native-resolution crop around the field as evidence of the value
            # that actually landed (a whole-window diff cannot see a 2-digit
            # change in a 48x27 field).
            expect_hwnd = command.get("expect_hwnd")
            expect_title = command.get("expect_title")
            x, y = command.get("x"), command.get("y")
            if not isinstance(x, int) or isinstance(x, bool) or not isinstance(y, int) or isinstance(y, bool):
                return {"ok": False, "error": "POINT_REQUIRED"}
            if expect_hwnd is None:
                return {"ok": False, "error": "POINT_OUTSIDE_TARGET"}
            rect = window_info(int(expect_hwnd))["rect"]
            if not point_in_rect(rect, x, y):
                return {"ok": False, "error": "POINT_OUTSIDE_TARGET",
                                  "target_rect": rect}
            fg = verify_foreground(expect_hwnd, expect_title)
            if fg is None:
                return {"ok": False, "error": "FOREGROUND_MISMATCH",
                                  "foreground": foreground_info()}
            if not user.SetCursorPos(int(x), int(y)):
                return {"ok": False, "error": "CURSOR_MOVE_FAILED"}
            if not send_mouse("dblclick", x, y):
                return {"ok": False, "error": "DISPATCH_FAILED", "partial_input": True}
            time.sleep(0.18)
            send_hotkey(0x41, {"ctrl": True})
            time.sleep(0.05)
            full_text = str(command.get("text", ""))
            field_text = full_text[:64]
            typed = send_text(field_text)
            time.sleep(0.08)
            commit = command.get("commit", "enter")
            if commit == "enter":
                send_key(0x0D)
            elif commit == "tab":
                send_key(0x09)
            time.sleep(0.15)
            win_w, win_h = rect[2] - rect[0], rect[3] - rect[1]
            rw = command.get("region_w", 280)
            rh = command.get("region_h", 64)
            if not isinstance(rw, int) or isinstance(rw, bool):
                rw = 280
            if not isinstance(rh, int) or isinstance(rh, bool):
                rh = 64
            rw = max(16, min(rw, win_w)); rh = max(16, min(rh, win_h))
            rl = max(0, min(int(x) - rect[0] - rw // 2, win_w - rw))
            rt = max(0, min(int(y) - rect[1] - rh // 2, win_h - rh))
            readback = capture(command["path"], int(expect_hwnd), [rl, rt, rw, rh])
            if readback is None:
                return {"ok": False, "error": "CAPTURE_FAILED", "partial_input": True}
            readback["region"] = [rl, rt, rw, rh]
            cursor = POINT(); user.GetCursorPos(c.byref(cursor))
            # sent: the whole requested text went out (cut at 64 chars or stopped early = not sent).
            return {"ok": True, "sent": typed == len(field_text) and len(full_text) <= 64, "typed": typed,
                              "cursor": [cursor.x, cursor.y],
                              "foreground": foreground_info(), "readback": readback}
        elif op == "ink":
            hwnd = command.get("hwnd")
            if not isinstance(hwnd, int) or isinstance(hwnd, bool) or not user.IsWindow(hwnd):
                return {"ok": False, "error": "WINDOW_NOT_FOUND"}
            grid = ink_grid(hwnd)
            if grid is None:
                return {"ok": False, "error": "CAPTURE_FAILED"}
            return {"ok": True, **grid}
        elif op in ("uia_tree", "uia_invoke", "uia_setvalue", "uia_get", "uia_focus"):
            # Structured channel. The target window must be the authorized one;
            # actions additionally require it to be the foreground window
            # (the Core host focuses it first, same contract as mouse input).
            expect_hwnd = command.get("expect_hwnd")
            expect_title = command.get("expect_title")
            if expect_hwnd is None:
                return {"ok": False, "error": "WINDOW_REQUIRED"}
            info = window_info(int(expect_hwnd))
            if not info or not same_target(info, expect_hwnd, expect_title):
                return {"ok": False, "error": "WINDOW_NOT_FOUND"}
            if op in ("uia_invoke", "uia_setvalue"):
                fg = verify_foreground(expect_hwnd, expect_title)
                if fg is None:
                    return {"ok": False, "error": "FOREGROUND_MISMATCH",
                                      "foreground": foreground_info()}
            request = {"hwnd": int(expect_hwnd),
                       "mode": {"uia_tree": "tree", "uia_invoke": "invoke", "uia_setvalue": "setvalue",
                                "uia_get": "get", "uia_focus": "focus"}[op]}
            if op == "uia_tree":
                request["maxDepth"] = command.get("max_depth", 6)
                request["maxNodes"] = command.get("max_nodes", 300)
            elif op != "uia_focus":
                request["name"] = str(command.get("name", ""))
                request["type"] = str(command.get("type", ""))
                request["automationId"] = str(command.get("automation_id", ""))[:200]
                request["within"] = str(command.get("within", ""))[:200]
                if op == "uia_setvalue":
                    request["value"] = str(command.get("value", ""))
            result = run_uia(request)
            result["foreground"] = foreground_info()
            return result
        elif op == "capture":
            hwnd = command.get("hwnd")
            result = capture(command["path"], int(hwnd) if hwnd else None, command.get("region"),
                             command.get("max_dim"))
            if result is None:
                return {"ok": False, "error": "CAPTURE_FAILED"}
            result["foreground"] = foreground_info()
            return {"ok": True, **result}
        else:
            return {"ok": False, "error": "OP_UNKNOWN"}
    except Exception as error:
        return {"ok": False, "error": type(error).__name__ + ":" + str(error)[:120]}


def main():
    try:
        # The Core host writes UTF-8 JSON; text-mode stdin would decode with
        # the locale codepage and garble non-ASCII window titles / typed text.
        command = json.loads(sys.stdin.buffer.read().decode("utf-8"))
        if not isinstance(command, dict):
            raise ValueError("command")
    except Exception:
        print(json.dumps({"ok": False, "error": "COMMAND_INVALID"})); return 1
    print(json.dumps(handle(command)))
    return 0


def serve():
    """Persistent mode: one JSON command per stdin line, one JSON line per answer,
    strictly in order (the Core host keeps one command in flight). The caller's
    correlation "id" is echoed back; a malformed line answers COMMAND_INVALID
    and the loop goes on. EOF on stdin ends the process (and its UIA helper)."""
    inp, outp = sys.stdin.buffer, sys.stdout.buffer
    while True:
        raw = inp.readline()
        if not raw:
            break
        if not raw.strip():
            continue
        rid = None
        try:
            command = json.loads(raw.decode("utf-8"))
            if not isinstance(command, dict):
                raise ValueError("command")
            rid = command.pop("id", None)
            result = handle(command)
        except Exception:
            result = {"ok": False, "error": "COMMAND_INVALID"}
        result["id"] = rid
        outp.write((json.dumps(result) + "\n").encode("utf-8"))
        outp.flush()
    _uia_stop()
    return 0


if __name__ == "__main__":
    sys.exit(serve() if sys.argv[1:] == ["--serve"] else main())
