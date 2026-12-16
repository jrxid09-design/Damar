# Damar computer use: LibreOffice Calc object-model bridge (fixed-vocabulary UNO command socket
# that runs INSIDE LibreOffice). Shipped with Damar; cu-appmodel.cjs copies it into a Damar-owned
# LibreOffice profile (never the user's own profile) and starts LibreOffice with
#   -env:UserInstallation=<that profile>
#   "vnd.sun.star.script:cu_uno_server.py$start?language=Python&location=user" <document>
# (LibreOffice's --accept socket does not bind in every build, so the bridge runs in-process.)
# Startup contract, all from the environment cu-appmodel.cjs sets on the soffice process:
#   DAMAR_CU_BRIDGE_TOKEN      per-session secret; every request must carry it as "token"
#   DAMAR_CU_BRIDGE_HANDSHAKE  file this script writes {"port": N} to after binding
#   DAMAR_CU_BRIDGE_DOC        absolute path of the document the session is for
# It binds 127.0.0.1 on a port the OS picks (no fixed port), serves line-delimited JSON, and only
# knows a FIXED vocabulary (no arbitrary code):
#   reads:  ping, get_cell, get_range, get_format, get_charts
#   writes: set_cell, set_range, fill_down, set_bold, set_number_format, insert_chart, save_as,
#           export_pdf
# Damar never trusts a write's own answer: it verifies every write with a separate read of the
# document (or of the file on disk) afterwards.
import os, socket, threading, json, hmac

import uno
from com.sun.star.beans import PropertyValue

TOKEN = os.environ.get('DAMAR_CU_BRIDGE_TOKEN', '')
HANDSHAKE = os.environ.get('DAMAR_CU_BRIDGE_HANDSHAKE', '')
DOC_PATH = os.environ.get('DAMAR_CU_BRIDGE_DOC', '')

_lock = threading.Lock()
_doc_url = []  # the session document's current URL (save_as moves it)
_started = False


def _desktop():
    return XSCRIPTCONTEXT.getDesktop()  # noqa: F821 (injected by the script framework)


def _find_doc():
    if not _doc_url and DOC_PATH:
        _doc_url.append(uno.systemPathToFileUrl(DOC_PATH))
    want = _doc_url[0].lower() if _doc_url else ''
    enum = _desktop().getComponents().createEnumeration()
    while enum.hasMoreElements():
        comp = enum.nextElement()
        try:
            url = comp.getURL() if hasattr(comp, 'getURL') else ''
        except Exception:
            url = ''
        if want and (url or '').lower() == want and hasattr(comp, 'getSheets'):
            return comp
    raise RuntimeError('UNO_DOC_NOT_FOUND')


def _sheet(doc, name=None):
    sheets = doc.getSheets()
    if name:
        return sheets.getByName(name)
    return sheets.getByIndex(0)


def _parse_cell(ref):
    ref = ref.strip().upper()
    col = 0
    i = 0
    while i < len(ref) and ref[i].isalpha():
        col = col * 26 + (ord(ref[i]) - 64)
        i += 1
    row = int(ref[i:])
    return col - 1, row - 1


def _parse_range(ref):
    if ':' in ref:
        a, b = ref.split(':', 1)
        c1, r1 = _parse_cell(a)
        c2, r2 = _parse_cell(b)
        return c1, r1, c2, r2
    c, r = _parse_cell(ref)
    return c, r, c, r


def _read_block(sheet, c1, r1, c2, r2):
    rng = sheet.getCellRangeByPosition(c1, r1, c2, r2)
    data = rng.getDataArray()
    forms = rng.getFormulaArray()
    out = []
    for i, row in enumerate(data):
        vals = []
        for j, v in enumerate(row):
            f = forms[i][j]
            if f and f.startswith('='):
                vals.append({'v': v, 'f': f})
            elif isinstance(v, float) and v == 0 and f == '':
                vals.append({'v': None, 'f': ''})
            else:
                vals.append({'v': v, 'f': f})
        out.append(vals)
    return out


def _set_one(cell, item):
    if isinstance(item, dict) and 'formula' in item:
        cell.setFormula(str(item['formula']))
    elif isinstance(item, str) and item.startswith('='):
        cell.setFormula(item)
    elif isinstance(item, (int, float)):
        cell.setValue(float(item))
    elif item is None:
        cell.setString('')
    else:
        cell.setString(str(item))


def _exec(cmd):
    op = cmd.get('cmd')
    doc = _find_doc()
    sheet = _sheet(doc, cmd.get('sheet'))
    if op == 'ping':
        return {'ok': True, 'pong': True, 'docUrl': doc.getURL()}
    if op == 'get_cell':
        c, r = _parse_cell(cmd['cell'])
        cell = sheet.getCellByPosition(c, r)
        return {'ok': True, 'cell': cmd['cell'], 'value': cell.getValue(),
                'string': cell.getString(), 'formula': cell.getFormula()}
    if op == 'get_range':
        c1, r1, c2, r2 = _parse_range(cmd['range'])
        return {'ok': True, 'range': cmd['range'], 'rows': _read_block(sheet, c1, r1, c2, r2)}
    if op == 'get_format':
        c, r = _parse_cell(cmd['cell'])
        cell = sheet.getCellByPosition(c, r)
        key = cell.getPropertyValue('NumberFormat')
        try:
            fmt = doc.getNumberFormats().getByKey(key).getPropertyValue('FormatString')
        except Exception:
            fmt = None
        return {'ok': True, 'cell': cmd['cell'], 'weight': cell.getPropertyValue('CharWeight'),
                'numberFormat': fmt}
    if op == 'get_charts':
        charts = sheet.getCharts()
        out = []
        for name in charts.getElementNames():
            ranges = []
            for a in charts.getByName(name).getRanges():
                ranges.append([a.StartColumn, a.StartRow, a.EndColumn, a.EndRow])
            out.append({'name': name, 'ranges': ranges})
        return {'ok': True, 'charts': out}
    if op == 'set_cell':
        c, r = _parse_cell(cmd['cell'])
        cell = sheet.getCellByPosition(c, r)
        _set_one(cell, cmd.get('value'))
        return {'ok': True, 'cell': cmd['cell'], 'readback': {
            'value': cell.getValue(), 'string': cell.getString(), 'formula': cell.getFormula()}}
    if op == 'set_range':
        c0, r0 = _parse_cell(cmd['start'])
        rows = cmd['rows']
        for i, row in enumerate(rows):
            for j, item in enumerate(row):
                _set_one(sheet.getCellByPosition(c0 + j, r0 + i), item)
        return {'ok': True, 'start': cmd['start'],
                'readback': _read_block(sheet, c0, r0, c0 + len(rows[0]) - 1, r0 + len(rows) - 1)}
    if op == 'fill_down':
        c1, r1 = _parse_cell(cmd['from'])
        c2, r2 = _parse_cell(cmd['to'])
        src = sheet.getCellRangeByPosition(c1, r1, c1, r1)
        src_addr = src.getRangeAddress()
        for r in range(r1 + 1, r2 + 1):
            addr = uno.createUnoStruct('com.sun.star.table.CellAddress')
            addr.Sheet = src_addr.Sheet
            addr.Column = c1
            addr.Row = r
            sheet.copyRange(addr, src_addr)
        return {'ok': True, 'readback': _read_block(sheet, c1, r1, c2, r2)}
    if op == 'set_bold':
        c1, r1, c2, r2 = _parse_range(cmd['range'])
        rng = sheet.getCellRangeByPosition(c1, r1, c2, r2)
        # com.sun.star.awt.FontWeight: NORMAL = 100.0, BOLD = 150.0
        rng.setPropertyValue('CharWeight', 150.0 if cmd.get('bold', True) else 100.0)
        cell = sheet.getCellByPosition(c1, r1)
        return {'ok': True, 'range': cmd['range'],
                'readbackWeight': cell.getPropertyValue('CharWeight')}
    if op == 'set_number_format':
        c1, r1, c2, r2 = _parse_range(cmd['range'])
        fmt = cmd.get('format', 'thousands')
        fmt_str = '#,##0' if fmt == 'thousands' else fmt
        nf = doc.getNumberFormats()
        locale = uno.createUnoStruct('com.sun.star.lang.Locale')
        locale.Language = 'en'
        locale.Country = 'US'
        key = nf.queryKey(fmt_str, locale, True)
        if key == -1:
            nf.addNewByName('CU_FMT_' + fmt_str, fmt_str)
            key = nf.queryKey(fmt_str, locale, True)
        rng = sheet.getCellRangeByPosition(c1, r1, c2, r2)
        rng.setPropertyValue('NumberFormat', key)
        cell = sheet.getCellByPosition(c1, r1)
        return {'ok': True, 'range': cmd['range'], 'formatKey': key,
                'readbackFormat': cell.getPropertyValue('NumberFormat')}
    if op == 'insert_chart':
        c1, r1, c2, r2 = _parse_range(cmd['range'])
        name = cmd.get('name', 'CUChart')
        charts = sheet.getCharts()
        if charts.hasByName(name):
            charts.removeByName(name)
        rect = uno.createUnoStruct('com.sun.star.awt.Rectangle')
        rect.X, rect.Y, rect.Width, rect.Height = 8000, 8000, 12000, 8000
        rng = sheet.getCellRangeByPosition(c1, r1, c2, r2)
        addr = rng.getRangeAddress()
        # This build's XTableCharts: addNewByName(aName, aRect,
        # aRanges=FLAT []CellRangeAddress, bColumnHeaders, bRowHeaders)
        # (introspection-verified; there is no insertNewByName.)
        charts.addNewByName(name, rect, [addr],
                            bool(cmd.get('firstRowLabel', True)),
                            bool(cmd.get('firstColLabel', True)))
        chart = charts.getByName(name)
        chart_doc = chart.getEmbeddedObject()
        diagram_type = None
        try:
            diagram_type = str(chart_doc.getDiagram().getDiagramType())
        except Exception:
            pass
        return {'ok': True, 'chart': name, 'diagramType': diagram_type}
    if op == 'save_as':
        path = cmd['path'].replace('\\', '/')
        url = 'file:///' + path.lstrip('/')
        props = (PropertyValue('FilterName', 0, 'Calc MS Excel 2007 XML', 0),
                 PropertyValue('Overwrite', 0, True, 0))
        doc.storeAsURL(url, props)
        _doc_url[:] = [doc.getURL()]
        return {'ok': True, 'path': cmd['path']}
    if op == 'export_pdf':
        path = cmd['path'].replace('\\', '/')
        url = 'file:///' + path.lstrip('/')
        props = (PropertyValue('FilterName', 0, 'calc_pdf_Export', 0),
                 PropertyValue('Overwrite', 0, True, 0))
        doc.storeToURL(url, props)
        return {'ok': True, 'path': cmd['path']}
    return {'ok': False, 'error': 'UNKNOWN_CMD'}


def _serve():
    srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    srv.bind(('127.0.0.1', 0))
    srv.listen(4)
    tmp = HANDSHAKE + '.tmp'
    with open(tmp, 'w') as f:
        json.dump({'port': srv.getsockname()[1]}, f)
    os.replace(tmp, HANDSHAKE)
    while True:
        conn, _ = srv.accept()
        try:
            conn.settimeout(30)
            buf = b''
            while b'\n' not in buf and len(buf) < (1 << 20):
                chunk = conn.recv(65536)
                if not chunk:
                    break
                buf += chunk
            cmd = json.loads(buf.decode('utf-8').strip())
            if not isinstance(cmd, dict) or not hmac.compare_digest(str(cmd.pop('token', '')), TOKEN):
                resp = {'ok': False, 'error': 'BRIDGE_TOKEN_REJECTED'}
            else:
                with _lock:
                    try:
                        resp = _exec(cmd)
                    except Exception as e:
                        resp = {'ok': False, 'error': str(e)[:300]}
            conn.sendall((json.dumps(resp) + '\n').encode('utf-8'))
        except Exception as e:
            try:
                conn.sendall((json.dumps({'ok': False, 'error': str(e)[:300]}) + '\n').encode('utf-8'))
            except Exception:
                pass
        conn.close()


def start(*args):
    global _started
    if _started or not TOKEN or not HANDSHAKE or not DOC_PATH:
        return
    _started = True
    t = threading.Thread(target=_serve, daemon=True)
    t.start()


g_exportedScripts = (start,)
