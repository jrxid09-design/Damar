// UiaHelper - bench-phase UI Automation bridge for the Damar computer-use
// substrate. One-shot CLI: reads a JSON request on stdin, answers one JSON
// line on stdout. Modes:
//   {"mode":"tree","hwnd":123,"maxDepth":6,"maxNodes":300}
//     -> {"ok":true,"tree":{...}} element tree of the window: control type,
//        name, bounding rect, value (ValuePattern), toggle state, and the
//        actionable patterns exposed (Invoke/Value/Toggle/SelectionItem).
//   {"mode":"invoke","hwnd":123,"name":"OK","type":"Button"}
//     -> invokes the first matching element (InvokePattern, fallback
//        Toggle/SelectionItem, fallback legacy click via rect center is NOT
//        done here - pixel input stays with SendInput in the broker).
//   {"mode":"setvalue","hwnd":123,"name":"...","type":"Edit","value":"25"}
//     -> ValuePattern.SetValue on the first matching element.
//   {"mode":"get","hwnd":123,"name":"...","type":"ComboBox","automationId":"...","within":"..."}
//     -> read-only: ElemInfo (incl. current value) of the first matching
//        element; used for deterministic post-conditions. invoke/setvalue/get
//        accept the same selector: name / control type / automationId, and
//        "within" = name of an ancestor element to search under (e.g. the
//        LibreOffice Name Box has no stable name - its name IS the current
//        cell reference - but it is the first ComboBox under the toolbar
//        named "Formula Tool Bar").
//   {"mode":"focus","hwnd":123}
//     -> read-only: ElemInfo of the element that currently has keyboard
//        focus (AutomationElement.FocusedElement) plus its process id and
//        whether that process owns the target window; used to verify
//        keyboard actions that move focus/selection without changing pixels.
// Element identity is (name, control type) within one window - good enough
// for dialogs and panels; ambiguous matches report a count.
//
// Process model: with "--serve" the helper stays alive and answers one JSON
// request per stdin LINE with one JSON line on stdout (the desktop broker
// keeps exactly one instance per broker process, so the .NET/COM cold start
// happens once per session). Without arguments it is the original one-shot
// CLI (whole stdin = one request).
// Build (no project system needed; .NET Framework 4.x ships csc):
//   %WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe /nologo /out:UiaHelper.exe
//     /lib:%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\WPF
//     /r:UIAutomationClient.dll /r:UIAutomationTypes.dll /r:WindowsBase.dll
//     /r:System.Web.Extensions.dll UiaHelper.cs
using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows.Automation;

class UiaHelper
{
    static JavaScriptSerializer Json = new JavaScriptSerializer();

    static Dictionary<string, object> ElemInfo(AutomationElement el)
    {
        var d = new Dictionary<string, object>();
        try { d["type"] = el.Current.ControlType.ProgrammaticName.Replace("ControlType.", ""); }
        catch { d["type"] = "?"; }
        try { d["name"] = el.Current.Name ?? ""; } catch { d["name"] = ""; }
        try { var aid = el.Current.AutomationId; if (!string.IsNullOrEmpty(aid)) d["automationId"] = aid; } catch { }
        try
        {
            var r = el.Current.BoundingRectangle;
            d["rect"] = new int[] { (int)r.Left, (int)r.Top, (int)r.Width, (int)r.Height };
        }
        catch { d["rect"] = new int[] { 0, 0, 0, 0 }; }
        var pats = new List<string>();
        object p;
        if (el.TryGetCurrentPattern(ValuePattern.Pattern, out p))
        {
            pats.Add("Value");
            try { d["value"] = ((ValuePattern)p).Current.Value ?? ""; } catch { }
            try { d["valueRO"] = ((ValuePattern)p).Current.IsReadOnly; } catch { }
        }
        if (el.TryGetCurrentPattern(InvokePattern.Pattern, out p)) pats.Add("Invoke");
        if (el.TryGetCurrentPattern(TogglePattern.Pattern, out p))
        {
            pats.Add("Toggle");
            try { d["toggle"] = ((TogglePattern)p).Current.ToggleState.ToString(); } catch { }
        }
        if (el.TryGetCurrentPattern(SelectionItemPattern.Pattern, out p))
        {
            pats.Add("SelectionItem");
            try { d["selected"] = ((SelectionItemPattern)p).Current.IsSelected; } catch { }
        }
        if (el.TryGetCurrentPattern(TextPattern.Pattern, out p)) pats.Add("Text");
        d["patterns"] = pats.ToArray();
        try { d["enabled"] = el.Current.IsEnabled; } catch { }
        try { d["offscreen"] = el.Current.IsOffscreen; } catch { }
        return d;
    }

    static Dictionary<string, object> Walk(AutomationElement el, int depth, int maxDepth, int[] budget)
    {
        var d = ElemInfo(el);
        budget[0]--;
        if (depth < maxDepth && budget[0] > 0)
        {
            var kids = new List<object>();
            try
            {
                var child = TreeWalker.RawViewWalker.GetFirstChild(el);
                while (child != null && budget[0] > 0)
                {
                    kids.Add(Walk(child, depth + 1, maxDepth, budget));
                    child = TreeWalker.RawViewWalker.GetNextSibling(child);
                }
            }
            catch { }
            if (kids.Count > 0) d["children"] = kids.ToArray();
        }
        return d;
    }

    static AutomationElement FindFirst(AutomationElement root, string name, string type, string aid = "")
    {
        var conds = new List<Condition>();
        if (!string.IsNullOrEmpty(name)) conds.Add(new PropertyCondition(AutomationElement.NameProperty, name));
        if (!string.IsNullOrEmpty(aid)) conds.Add(new PropertyCondition(AutomationElement.AutomationIdProperty, aid));
        if (!string.IsNullOrEmpty(type))
        {
            foreach (var ct in new[] { ControlType.Button, ControlType.Edit, ControlType.MenuItem, ControlType.CheckBox,
                                       ControlType.RadioButton, ControlType.ComboBox, ControlType.ListItem, ControlType.TabItem,
                                       ControlType.Text, ControlType.Document, ControlType.Pane, ControlType.Window, ControlType.Slider,
                                       ControlType.Spinner, ControlType.Hyperlink, ControlType.TreeItem, ControlType.DataItem,
                                       ControlType.Header, ControlType.ToolBar, ControlType.Menu, ControlType.MenuBar, ControlType.StatusBar })
                if (ct.ProgrammaticName == "ControlType." + type) { conds.Add(new PropertyCondition(AutomationElement.ControlTypeProperty, ct)); break; }
        }
        if (conds.Count == 0) return null;
        Condition cond = conds.Count == 1 ? conds[0] : new AndCondition(conds.ToArray());
        try { return root.FindFirst(TreeScope.Descendants, cond); } catch { return null; }
    }

    // Element cache of the persistent (--serve) helper: a selector that resolved once is
    // re-used while the element is still alive (stale elements throw on access and are
    // re-resolved). Large accessibility trees (LibreOffice: ~2 s per descendant search)
    // make this the difference between a usable and an unusable post-condition read.
    static Dictionary<string, AutomationElement> Cache = new Dictionary<string, AutomationElement>();

    static AutomationElement Resolve(AutomationElement root, long hwnd, string within, string name, string type, string aid, out bool cached)
    {
        cached = false;
        string key = hwnd + "|" + within + "|" + name + "|" + type + "|" + aid;
        AutomationElement hit;
        if (Cache.TryGetValue(key, out hit))
        {
            try
            {
                var ct = hit.Current.ControlType;
                if (string.IsNullOrEmpty(name) || hit.Current.Name == name) { cached = true; return hit; }
            }
            catch { }
            Cache.Remove(key);
        }
        var scope = root;
        if (!string.IsNullOrEmpty(within))
        {
            scope = FindFirst(root, within, "");
            if (scope == null) return null;
        }
        var el = FindFirst(scope, name, type, aid);
        if (el != null) { if (Cache.Count > 64) Cache.Clear(); Cache[key] = el; }
        return el;
    }

    static int CountMatches(AutomationElement root, string name, string type)
    {
        if (string.IsNullOrEmpty(name)) return 1;
        var tmp = FindFirst(root, name, type);
        if (tmp == null) return 0;
        // cheap ambiguity probe: find all with the same condition, capped
        try
        {
            var conds = new List<Condition>();
            if (!string.IsNullOrEmpty(name)) conds.Add(new PropertyCondition(AutomationElement.NameProperty, name));
            Condition cond = conds.Count == 1 ? conds[0] : Condition.TrueCondition;
            var all = root.FindAll(TreeScope.Descendants, cond);
            return Math.Min(all.Count, 999);
        }
        catch { return 1; }
    }

    static void Main(string[] args)
    {
        if (args.Length > 0 && args[0] == "--serve")
        {
            var stdin = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
            var stdout = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false));
            stdout.AutoFlush = true;
            string line;
            while ((line = stdin.ReadLine()) != null)
            {
                if (line.Trim().Length == 0) continue;
                stdout.WriteLine(Json.Serialize(Handle(line)));
            }
            return;
        }
        string input = new StreamReader(Console.OpenStandardInput()).ReadToEnd();
        Out(Handle(input));
    }

    static Dictionary<string, object> Fail(string error)
    {
        return new Dictionary<string, object> { { "ok", false }, { "error", error } };
    }

    static Dictionary<string, object> Handle(string input)
    {
        try
        {
            var req = Json.Deserialize<Dictionary<string, object>>(input);
            string mode = req.ContainsKey("mode") ? (string)req["mode"] : "tree";
            long hwndVal = req.ContainsKey("hwnd") ? Convert.ToInt64(req["hwnd"]) : 0;
            var root = AutomationElement.FromHandle(new IntPtr(hwndVal));
            if (root == null) return Fail("WINDOW_NOT_FOUND");

            if (mode == "tree")
            {
                int maxDepth = req.ContainsKey("maxDepth") ? Convert.ToInt32(req["maxDepth"]) : 6;
                int maxNodes = req.ContainsKey("maxNodes") ? Convert.ToInt32(req["maxNodes"]) : 300;
                var budget = new int[] { maxNodes };
                var tree = Walk(root, 0, maxDepth, budget);
                return new Dictionary<string, object> { { "ok", true }, { "tree", tree }, { "truncated", budget[0] <= 0 } };
            }
            if (mode == "focus")
            {
                var el = AutomationElement.FocusedElement;
                if (el == null) return Fail("NO_FOCUSED_ELEMENT");
                int pid = 0, rootPid = 0;
                try { pid = el.Current.ProcessId; } catch { }
                try { rootPid = root.Current.ProcessId; } catch { }
                var info = ElemInfo(el);
                info["pid"] = pid;
                bool isRoot = false;
                try { isRoot = Automation.Compare(el, root); } catch { }
                return new Dictionary<string, object> { { "ok", true }, { "element", info }, { "inTargetProcess", pid != 0 && pid == rootPid }, { "isTargetWindow", isRoot } };
            }
            if (mode == "invoke" || mode == "setvalue" || mode == "get")
            {
                string name = req.ContainsKey("name") ? (string)req["name"] : "";
                string type = req.ContainsKey("type") ? (string)req["type"] : "";
                string aid = req.ContainsKey("automationId") ? (string)req["automationId"] : "";
                string within = req.ContainsKey("within") ? (string)req["within"] : "";
                bool cached;
                var el = Resolve(root, hwndVal, within, name, type, aid, out cached);
                if (el == null) return Fail("ELEMENT_NOT_FOUND");
                int matches = cached ? 1 : CountMatches(root, name, type);
                if (mode == "get")
                    return new Dictionary<string, object> { { "ok", true }, { "matches", matches }, { "cached", cached }, { "element", ElemInfo(el) } };
                object p;
                if (mode == "invoke")
                {
                    if (el.TryGetCurrentPattern(InvokePattern.Pattern, out p)) { ((InvokePattern)p).Invoke(); }
                    else if (el.TryGetCurrentPattern(TogglePattern.Pattern, out p)) { ((TogglePattern)p).Toggle(); }
                    else if (el.TryGetCurrentPattern(SelectionItemPattern.Pattern, out p)) { ((SelectionItemPattern)p).Select(); }
                    else return new Dictionary<string, object> { { "ok", false }, { "error", "NO_ACTIONABLE_PATTERN" }, { "matches", matches } };
                    return new Dictionary<string, object> { { "ok", true }, { "matches", matches }, { "element", ElemInfo(el) } };
                }
                string value = req.ContainsKey("value") ? (string)req["value"] : "";
                if (!el.TryGetCurrentPattern(ValuePattern.Pattern, out p)) return new Dictionary<string, object> { { "ok", false }, { "error", "NO_VALUE_PATTERN" }, { "matches", matches } };
                ((ValuePattern)p).SetValue(value);
                return new Dictionary<string, object> { { "ok", true }, { "matches", matches }, { "element", ElemInfo(el) } };
            }
            return Fail("MODE_UNKNOWN");
        }
        catch (Exception e)
        {
            return Fail(e.GetType().Name + ":" + e.Message.Substring(0, Math.Min(120, e.Message.Length)));
        }
    }

    static void Out(Dictionary<string, object> d)
    {
        Console.Out.WriteLine(Json.Serialize(d));
    }
}
