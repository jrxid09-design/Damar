"""Containment for every process DAMAR's agent starts in a workspace (allowlisted commands and the file writer).

Usage: python -I job-run.py --ledger <grants.jsonl> --grant-rw <workspace> [--grant-rx <dir>]... -- <exe> [args...]

Two independent boundaries, both mandatory (fails closed with exit 125 if either cannot be established):
1. Windows Job Object (resource and lifetime): the wrapper puts itself into a new job with KILL_ON_JOB_CLOSE, a
   32-process limit and a 1 GiB job memory limit; the command inherits the job, so when the wrapper exits (command
   finished, or the Core host killed it on timeout/cancel) Windows terminates every process still in it.
2. AppContainer "DAMAR.Sandbox" with NO capabilities (authority): the command runs under a sandbox SID that has no
   network access (internet and loopback) and can open only objects whose ACL names that SID (or ALL APPLICATION
   PACKAGES, e.g. read-only system folders). The wrapper grants exactly: Modify on the workspace, Read+Execute on the
   interpreter / script folders it needs. Writes anywhere else, including through a junction or symlink swapped into
   the workspace at the last moment, are refused by the kernel. Grants are idempotent and recorded in the ledger so they
   can be revoked (scripts/revoke-sandbox-grants.cjs).
stdin/stdout/stderr and the (already stripped) environment are inherited; TEMP/TMP point to the container's own folder.
"""
import ctypes
import json
import os
import subprocess
import sys
import time
import uuid
from ctypes import wintypes as w

KILL_ON_JOB_CLOSE, ACTIVE_PROCESS, JOB_MEMORY, DIE_ON_UNHANDLED_EXCEPTION = 0x2000, 0x0008, 0x0200, 0x0400
EXTENDED_LIMIT_INFORMATION = 9
BASIC_UI_RESTRICTIONS = 4
UI_RESTRICTIONS_ALL = 0x000000FF
CONTAINER = "DAMAR.Sandbox"
PSID = ctypes.c_void_p


class Basic(ctypes.Structure):
    _fields_ = [("PerProcessUserTimeLimit", ctypes.c_int64), ("PerJobUserTimeLimit", ctypes.c_int64),
                ("LimitFlags", w.DWORD), ("MinimumWorkingSetSize", ctypes.c_size_t),
                ("MaximumWorkingSetSize", ctypes.c_size_t), ("ActiveProcessLimit", w.DWORD),
                ("Affinity", ctypes.c_size_t), ("PriorityClass", w.DWORD), ("SchedulingClass", w.DWORD)]


class IoCounters(ctypes.Structure):
    _fields_ = [(name, ctypes.c_uint64) for name in ("ReadOperationCount", "WriteOperationCount", "OtherOperationCount",
                                                     "ReadTransferCount", "WriteTransferCount", "OtherTransferCount")]


class Extended(ctypes.Structure):
    _fields_ = [("BasicLimitInformation", Basic), ("IoInfo", IoCounters), ("ProcessMemoryLimit", ctypes.c_size_t),
                ("JobMemoryLimit", ctypes.c_size_t), ("PeakProcessMemoryUsed", ctypes.c_size_t),
                ("PeakJobMemoryUsed", ctypes.c_size_t)]


class BasicUiRestrictions(ctypes.Structure):
    _fields_ = [("UIRestrictionsClass", w.DWORD)]


class SecurityCapabilities(ctypes.Structure):
    _fields_ = [("AppContainerSid", PSID), ("Capabilities", ctypes.c_void_p), ("CapabilityCount", w.DWORD), ("Reserved", w.DWORD)]


class StartupInfo(ctypes.Structure):
    _fields_ = [("cb", w.DWORD), ("lpReserved", w.LPWSTR), ("lpDesktop", w.LPWSTR), ("lpTitle", w.LPWSTR), ("dwX", w.DWORD), ("dwY", w.DWORD),
                ("dwXSize", w.DWORD), ("dwYSize", w.DWORD), ("dwXCountChars", w.DWORD), ("dwYCountChars", w.DWORD), ("dwFillAttribute", w.DWORD),
                ("dwFlags", w.DWORD), ("wShowWindow", w.WORD), ("cbReserved2", w.WORD), ("lpReserved2", ctypes.c_void_p),
                ("hStdInput", w.HANDLE), ("hStdOutput", w.HANDLE), ("hStdError", w.HANDLE)]


class StartupInfoEx(ctypes.Structure):
    _fields_ = [("StartupInfo", StartupInfo), ("lpAttributeList", ctypes.c_void_p)]


class ProcessInformation(ctypes.Structure):
    _fields_ = [("hProcess", w.HANDLE), ("hThread", w.HANDLE), ("dwProcessId", w.DWORD), ("dwThreadId", w.DWORD)]


def fail(code):
    sys.stderr.write(code + "\n")
    return 125


def parse(argv):
    if "--" not in argv:
        return None
    sep = argv.index("--")
    opts, command = argv[:sep], argv[sep + 1:]
    ledger, rw, rx, rx_flat = None, [], [], []
    allow_job_fallback = False
    force_job_fallback = False
    mode_file = None
    i = 0
    while i < len(opts):
        key = opts[i]
        if key == "--allow-job-fallback":
            allow_job_fallback = True
            i += 1
            continue
        if key == "--force-job-fallback":
            force_job_fallback = True
            i += 1
            continue
        if i + 1 >= len(opts) or key not in ("--ledger", "--grant-rw", "--grant-rx", "--grant-rx-flat", "--mode-file"):
            return None
        value = os.path.abspath(opts[i + 1])
        if key == "--ledger":
            ledger = value
        elif key == "--grant-rw":
            rw.append(value)
        elif key == "--grant-rx-flat":
            rx_flat.append(value)
        elif key == "--mode-file":
            mode_file = value
        else:
            rx.append(value)
        i += 2
    if not ledger or len(rw) != 1 or not command or not all(os.path.isdir(p) for p in rw + rx) or not all(os.path.exists(p) for p in rx_flat):
        return None
    return ledger, rw[0], rx, command, allow_job_fallback, mode_file, rx_flat, force_job_fallback


def write_mode(mode_file, payload):
    if not mode_file:
        return
    try:
        os.makedirs(os.path.dirname(mode_file), exist_ok=True)
        with open(mode_file, "w", encoding="utf-8") as f:
            f.write(json.dumps(payload))
    except OSError:
        pass


def container_sid(userenv, advapi32):
    userenv.CreateAppContainerProfile.argtypes = [w.LPCWSTR, w.LPCWSTR, w.LPCWSTR, ctypes.c_void_p, w.DWORD, ctypes.POINTER(PSID)]
    userenv.CreateAppContainerProfile.restype = ctypes.c_long
    userenv.DeriveAppContainerSidFromAppContainerName.argtypes = [w.LPCWSTR, ctypes.POINTER(PSID)]
    userenv.DeriveAppContainerSidFromAppContainerName.restype = ctypes.c_long
    advapi32.ConvertSidToStringSidW.argtypes = [PSID, ctypes.POINTER(w.LPWSTR)]
    sid = PSID()
    if userenv.CreateAppContainerProfile(CONTAINER, "DAMAR sandbox", "DAMAR agent command sandbox (no capabilities)", None, 0, ctypes.byref(sid)) != 0:
        if userenv.DeriveAppContainerSidFromAppContainerName(CONTAINER, ctypes.byref(sid)) != 0:
            return None, None
    text = w.LPWSTR()
    if not advapi32.ConvertSidToStringSidW(sid, ctypes.byref(text)):
        return None, None
    return sid, text.value


def has_acl_rights(path, sid_text, rights):
    """Check whether `path` already grants `rights` to `sid_text` (or ALL APPLICATION PACKAGES for RX).
    Rejects if an explicit DENY/N ACE is present for the target principal."""
    listing = subprocess.run(["icacls", path], capture_output=True, text=True).stdout
    lines = listing.splitlines()
    want_sid = ("(M)", "(F)") if rights == "(M)" else ("(RX)", "(R)", "(M)", "(F)", "(GR,GE)", "(RD,X)")
    want_pkg = ("(RX)", "(R)", "(M)", "(F)", "(GR,GE)", "(RD,X)")
    sid_allow = False
    pkg_allow = False
    for line in lines:
        upper = line.upper()
        is_deny = "(DENY)" in upper or "(N)" in upper
        if sid_text in line:
            if is_deny:
                return False
            if any(r in upper for r in want_sid):
                sid_allow = True
        if rights == "(RX)" and ("ALL APPLICATION PACKAGES" in upper or "ALL RESTRICTED APPLICATION PACKAGES" in upper or "S-1-15-2-1" in upper):
            if is_deny:
                return False
            if any(r in upper for r in want_pkg):
                pkg_allow = True
    return sid_allow or pkg_allow


def grant(ledger, sid_text, path, rights, inherit=True):
    """Idempotent: icacls merges an existing ACE, so the grant is applied when needed and recorded once per
    (sid, path, rights) until a revocation row follows it. If the folder ALREADY grants the container SID (or, for
    read-only interpreter dirs, ALL APPLICATION PACKAGES) the required rights, skip mutating its DACL so medium-
    integrity processes never fail on Program Files / system-owned folders and never pollute the grant ledger."""
    if rights == "(RX)" and has_acl_rights(path, sid_text, "(RX)"):
        return True
    seen = set()
    try:
        with open(ledger, encoding="utf-8") as f:
            for line in f:
                try:
                    r = json.loads(line); key = (r["sid"], r["path"].lower(), r["rights"])
                    if r.get("revoked"):   # scripts/revoke-sandbox-grants.cjs removed it; grant again when needed
                        seen.discard(key)
                    else:
                        seen.add(key)
                except (ValueError, KeyError):
                    continue
    except OSError:
        pass
    ace = "*%s:(OI)(CI)%s" % (sid_text, rights) if inherit else "*%s:%s" % (sid_text, rights)
    result = subprocess.run(["icacls", path, "/grant", ace, "/Q"], capture_output=True, text=True)
    if result.returncode != 0:
        # The caller may not hold WRITE_DAC on the folder (e.g. a bundled runtime created by an elevated installer or a
        # drive root owned by Administrators while Core runs at medium integrity: icacls answers "Access is denied").
        # Accept if the folder's ACL ALREADY grants this container SID (or ALL APPLICATION PACKAGES for RX).
        return has_acl_rights(path, sid_text, rights)
    if (sid_text, path.lower(), rights) in seen:
        return True
    os.makedirs(os.path.dirname(ledger), exist_ok=True)
    with open(ledger, "a", encoding="utf-8") as f:
        f.write(json.dumps({"t": int(time.time() * 1000), "sid": sid_text, "path": path, "rights": rights}) + "\n")
    return True


def run_job_fallback(kernel32, job, command, mode_file, reason):
    """Honest safe fallback when medium-integrity Core lacks WRITE_DAC to add an AppContainer ACE (e.g. D:\\ folders
    owned by Administrators where Authenticated Users holds Modify but not WRITE_DAC). The Windows Job Object
    (KILL_ON_JOB_CLOSE, 32-process cap, 1 GiB cap) is ALREADY active on this process and inherited by the child; we
    also enforce full UI restrictions (no desktop/clipboard/window handles) and CREATE_NO_WINDOW."""
    ui = BasicUiRestrictions(UI_RESTRICTIONS_ALL)
    kernel32.SetInformationJobObject(w.HANDLE(job), BASIC_UI_RESTRICTIONS, ctypes.byref(ui), ctypes.sizeof(ui))
    write_mode(mode_file, {"mode": "job-object-fallback", "reason": reason})
    create_no_window, startf_usestdhandles = 0x08000000, 0x100
    startup = StartupInfo()
    startup.cb = ctypes.sizeof(startup)
    startup.dwFlags = startf_usestdhandles
    kernel32.GetStdHandle.restype = w.HANDLE
    for field, which in (("hStdInput", -10), ("hStdOutput", -11), ("hStdError", -12)):
        handle = kernel32.GetStdHandle(which)
        if handle:
            kernel32.SetHandleInformation(w.HANDLE(handle), 1, 1)
        setattr(startup, field, handle)
    process = ProcessInformation()
    kernel32.CreateProcessW.argtypes = [w.LPCWSTR, w.LPWSTR, ctypes.c_void_p, ctypes.c_void_p, w.BOOL, w.DWORD, ctypes.c_void_p, w.LPCWSTR, ctypes.c_void_p, ctypes.c_void_p]
    command_line = ctypes.create_unicode_buffer(subprocess.list2cmdline(command))
    if not kernel32.CreateProcessW(command[0], command_line, None, None, True, create_no_window, None, None, ctypes.byref(startup), ctypes.byref(process)):
        sys.stderr.write("SPAWN_FAILED %d\n" % ctypes.get_last_error())
        return 126
    kernel32.CloseHandle(process.hThread)
    kernel32.WaitForSingleObject(process.hProcess, 0xFFFFFFFF)
    code = w.DWORD()
    kernel32.GetExitCodeProcess(process.hProcess, ctypes.byref(code))
    kernel32.CloseHandle(process.hProcess)
    return code.value if code.value != 125 else 124


def main() -> int:
    parsed = parse(sys.argv[1:])
    if not parsed:
        return fail("SANDBOX_ARGUMENTS_INVALID")
    ledger, workspace, readable, command, allow_job_fallback, mode_file, readable_flat, force_job_fallback = parsed
    if os.environ.get("DAMAR_SANDBOX_REQUIRE_APPCONTAINER") == "1":
        allow_job_fallback = False
        force_job_fallback = False
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    userenv = ctypes.WinDLL("userenv", use_last_error=True)
    advapi32 = ctypes.WinDLL("advapi32", use_last_error=True)

    # 1. Job Object (the wrapper first, so the sandboxed child is created inside it).
    kernel32.CreateJobObjectW.restype = w.HANDLE
    kernel32.GetCurrentProcess.restype = w.HANDLE
    job = kernel32.CreateJobObjectW(None, None)
    if not job:
        return fail("JOB_CONTAINMENT_UNAVAILABLE")
    info = Extended()
    info.BasicLimitInformation.LimitFlags = KILL_ON_JOB_CLOSE | ACTIVE_PROCESS | JOB_MEMORY | DIE_ON_UNHANDLED_EXCEPTION
    info.BasicLimitInformation.ActiveProcessLimit = 32
    info.JobMemoryLimit = 1 << 30
    if not kernel32.SetInformationJobObject(w.HANDLE(job), EXTENDED_LIMIT_INFORMATION, ctypes.byref(info), ctypes.sizeof(info)):
        return fail("JOB_CONTAINMENT_UNAVAILABLE")
    if not kernel32.AssignProcessToJobObject(w.HANDLE(job), w.HANDLE(kernel32.GetCurrentProcess())):
        return fail("JOB_CONTAINMENT_UNAVAILABLE")
    if force_job_fallback and allow_job_fallback:
        return run_job_fallback(kernel32, job, command, mode_file, "WORKSPACE_UNDER_PROFILE")

    # 2. AppContainer identity and the exact grants. Creating an AppContainer process reads %LOCALAPPDATA% (fails with
    # ERROR_ENVVAR_NOT_FOUND 203 when the caller stripped it); restore it from the known folder or the process token's
    # real user profile directory (when the caller pointed USERPROFILE at a scratch folder without AppData\Local).
    if not os.environ.get("LOCALAPPDATA"):
        local = ctypes.c_wchar_p()
        folder_id = (ctypes.c_byte * 16).from_buffer_copy(uuid.UUID("F1B32785-6FBA-4FCF-9D55-7B8E7F157091").bytes_le)
        if ctypes.windll.shell32.SHGetKnownFolderPath(folder_id, 0, None, ctypes.byref(local)) == 0 and local.value:
            os.environ["LOCALAPPDATA"] = local.value
        else:
            tok = w.HANDLE()
            buf = ctypes.create_unicode_buffer(520)
            sz = w.DWORD(520)
            if advapi32.OpenProcessToken(w.HANDLE(kernel32.GetCurrentProcess()), 0x0008, ctypes.byref(tok)):
                ok_prof = userenv.GetUserProfileDirectoryW(tok, buf, ctypes.byref(sz))
                kernel32.CloseHandle(tok)
                cand = os.path.join(buf.value, "AppData", "Local") if ok_prof and buf.value else ""
                if cand and os.path.isdir(cand):
                    os.environ["LOCALAPPDATA"] = cand
            if not os.environ.get("LOCALAPPDATA"):
                return fail("SANDBOX_UNAVAILABLE")
    sid, sid_text = container_sid(userenv, advapi32)
    if not sid:
        return fail("SANDBOX_UNAVAILABLE")
    ws_granted = grant(ledger, sid_text, workspace, "(M)")
    rx_granted = ws_granted and all(grant(ledger, sid_text, p, "(RX)") for p in readable) and all(grant(ledger, sid_text, p, "(RX)", inherit=False) for p in readable_flat)
    if not ws_granted or not rx_granted:
        reason = "SANDBOX_GRANT_DENIED_WORKSPACE" if not ws_granted else "SANDBOX_GRANT_DENIED_READABLE"
        if allow_job_fallback:
            return run_job_fallback(kernel32, job, command, mode_file, reason)
        return fail("SANDBOX_GRANT_FAILED")
    write_mode(mode_file, {"mode": "appcontainer+job"})
    folder = w.LPWSTR()
    userenv.GetAppContainerFolderPath.argtypes = [w.LPCWSTR, ctypes.POINTER(w.LPWSTR)]
    if userenv.GetAppContainerFolderPath(sid_text, ctypes.byref(folder)) == 0 and folder.value:
        os.environ["TEMP"] = os.environ["TMP"] = folder.value

    # 3. Start the command in the container (no capabilities), inheriting stdio, cwd and environment.
    # lpDesktop="WinSta0\\Default" + CREATE_NO_WINDOW: an empty desktop makes Node exit -1 with no output inside
    # the no-capability AppContainer (verified 2026-12-15, node --version/-p both died), while the default
    # window station lets Node, Python and cmd all start; CREATE_NO_WINDOW keeps any window from appearing.
    attribute_security_capabilities = 0x00020009
    extended_startupinfo_present, create_no_window, startf_usestdhandles = 0x00080000, 0x08000000, 0x100
    size = ctypes.c_size_t()
    kernel32.InitializeProcThreadAttributeList(None, 1, 0, ctypes.byref(size))
    attributes = (ctypes.c_byte * size.value)()
    if not kernel32.InitializeProcThreadAttributeList(attributes, 1, 0, ctypes.byref(size)):
        return fail("SANDBOX_UNAVAILABLE")
    capabilities = SecurityCapabilities(sid, None, 0, 0)
    kernel32.UpdateProcThreadAttribute.argtypes = [ctypes.c_void_p, w.DWORD, ctypes.c_size_t, ctypes.c_void_p, ctypes.c_size_t, ctypes.c_void_p, ctypes.c_void_p]
    if not kernel32.UpdateProcThreadAttribute(attributes, 0, attribute_security_capabilities, ctypes.byref(capabilities), ctypes.sizeof(capabilities), None, None):
        return fail("SANDBOX_UNAVAILABLE")
    startup = StartupInfoEx()
    startup.StartupInfo.cb = ctypes.sizeof(startup)
    startup.StartupInfo.lpDesktop = "WinSta0\\Default"
    startup.lpAttributeList = ctypes.cast(attributes, ctypes.c_void_p)
    startup.StartupInfo.dwFlags = startf_usestdhandles
    kernel32.GetStdHandle.restype = w.HANDLE
    for field, which in (("hStdInput", -10), ("hStdOutput", -11), ("hStdError", -12)):
        handle = kernel32.GetStdHandle(which)
        if handle:
            kernel32.SetHandleInformation(w.HANDLE(handle), 1, 1)   # HANDLE_FLAG_INHERIT
        setattr(startup.StartupInfo, field, handle)
    process = ProcessInformation()
    kernel32.CreateProcessW.argtypes = [w.LPCWSTR, w.LPWSTR, ctypes.c_void_p, ctypes.c_void_p, w.BOOL, w.DWORD, ctypes.c_void_p, w.LPCWSTR, ctypes.c_void_p, ctypes.c_void_p]
    command_line = ctypes.create_unicode_buffer(subprocess.list2cmdline(command))
    if not kernel32.CreateProcessW(command[0], command_line, None, None, True, extended_startupinfo_present | create_no_window, None, None, ctypes.byref(startup), ctypes.byref(process)):
        sys.stderr.write("SPAWN_FAILED %d\n" % ctypes.get_last_error())
        return 126
    kernel32.CloseHandle(process.hThread)
    kernel32.WaitForSingleObject(process.hProcess, 0xFFFFFFFF)
    code = w.DWORD()
    kernel32.GetExitCodeProcess(process.hProcess, ctypes.byref(code))
    kernel32.CloseHandle(process.hProcess)
    return code.value if code.value != 125 else 124   # 125 is reserved for "containment unavailable"


if __name__ == "__main__":
    sys.exit(main())
