"""piframe stdlib-only persistent Jupyter-style Python kernel worker.

Control channel uses fd 3 (JSONL requests) and fd 4 (JSONL events), never stdout/stderr.
"""
import __future__
import ast
import base64
import codecs
import importlib.abc
import importlib.machinery
import importlib.util
import io
import json
import linecache
import os
import shlex
import signal
import subprocess
import sys
import threading
import time
import tokenize
import traceback
import types

MAX_STREAM_BYTES = 2 * 1024 * 1024  # 2 MiB total stream text per cell run
MAX_TEXT_MIME_BYTES = 2 * 1024 * 1024  # 2 MiB per text MIME payload
MAX_IMAGE_BASE64_BYTES = 10 * 1024 * 1024  # 10 MiB per base64 image payload

# Ensure Matplotlib uses a non-interactive backend even if env was not preset.
os.environ.setdefault('MPLBACKEND', 'Agg')

requests = os.fdopen(3, 'r', encoding='utf-8')
events = os.fdopen(4, 'w', encoding='utf-8', buffering=1)
emit_lock = threading.Lock()
worker_file = os.path.abspath(__file__)

user_module = types.ModuleType('__main__')
namespace = user_module.__dict__
namespace['__builtins__'] = __builtins__
namespace['_oh'] = {}
sys.modules['__main__'] = user_module

future_flags = 0
execution_counter = 0
current_run_id = None
sys.stdin = open(os.devnull, 'r')
parent_pid = os.getppid()


def watch_parent():
    """Terminate the entire process group if the parent Electron process exits."""
    while True:
        time.sleep(0.25)
        if parent_pid <= 1 or os.getppid() != parent_pid:
            os.killpg(os.getpgrp(), signal.SIGKILL)


threading.Thread(target=watch_parent, daemon=True).start()


def emit(value):
    with emit_lock:
        events.write(json.dumps(value, ensure_ascii=True) + '\n')
        events.flush()


def _truncate_text(text, max_bytes=MAX_TEXT_MIME_BYTES):
    raw = text.encode('utf-8', errors='replace')
    if len(raw) <= max_bytes:
        return text
    clipped = raw[:max_bytes].decode('utf-8', errors='ignore')
    return clipped + '\n... [output truncated]'


def _encode_mime_value(mime, value):
    if value is None:
        return None
    if mime.startswith('image/') and mime != 'image/svg+xml':
        if isinstance(value, (bytes, bytearray, memoryview)):
            b64 = base64.b64encode(bytes(value)).decode('ascii')
        elif isinstance(value, str):
            b64 = value
        else:
            return None
        if len(b64) > MAX_IMAGE_BASE64_BYTES:
            return None
        return b64
    if mime == 'application/json':
        if isinstance(value, str):
            try:
                parsed = json.loads(value)
                encoded = json.dumps(parsed)
                if len(encoded.encode('utf-8')) <= MAX_TEXT_MIME_BYTES:
                    return parsed
                return None
            except Exception:
                return _truncate_text(value)
        try:
            encoded = json.dumps(value)
            if len(encoded.encode('utf-8')) <= MAX_TEXT_MIME_BYTES:
                return value
            return None
        except Exception:
            return None
    if isinstance(value, (bytes, bytearray, memoryview)):
        text = bytes(value).decode('utf-8', errors='replace')
    elif isinstance(value, str):
        text = value
    else:
        text = str(value)
    return _truncate_text(text)


def _unpack_repr_result(res):
    if isinstance(res, tuple) and len(res) == 2 and isinstance(res[1], dict):
        return res[0], res[1]
    return res, None


def extract_mime_bundle(obj):
    """Extract a Jupyter-compatible (data, metadata) MIME bundle from an object."""
    data = {}
    metadata = {}
    omitted_large_image = False

    # 1. _repr_mimebundle_ (highest priority)
    mimebundle_fn = getattr(obj, '_repr_mimebundle_', None)
    if callable(mimebundle_fn):
        try:
            res = mimebundle_fn(include=None, exclude=None)
            bundle, bundle_meta = _unpack_repr_result(res)
            if isinstance(bundle, dict):
                for mime, val in bundle.items():
                    if not isinstance(mime, str):
                        continue
                    encoded = _encode_mime_value(mime, val)
                    if encoded is not None:
                        data[mime] = encoded
                    elif mime.startswith('image/') and val is not None:
                        omitted_large_image = True
            if isinstance(bundle_meta, dict):
                metadata.update(bundle_meta)
        except Exception:
            pass

    # 2. Individual _repr_*_ hooks
    repr_methods = [
        ('_repr_png_', 'image/png'),
        ('_repr_jpeg_', 'image/jpeg'),
        ('_repr_svg_', 'image/svg+xml'),
        ('_repr_html_', 'text/html'),
        ('_repr_markdown_', 'text/markdown'),
        ('_repr_latex_', 'text/latex'),
        ('_repr_json_', 'application/json'),
    ]
    for method_name, mime in repr_methods:
        if mime in data:
            continue
        fn = getattr(obj, method_name, None)
        if not callable(fn):
            continue
        try:
            res = fn()
            if res is None:
                continue
            val, meta = _unpack_repr_result(res)
            encoded = _encode_mime_value(mime, val)
            if encoded is not None:
                data[mime] = encoded
                if isinstance(meta, dict):
                    metadata[mime] = meta
            elif mime.startswith('image/') and val is not None:
                omitted_large_image = True
        except Exception:
            pass

    # 3. Always include text/plain fallback
    if 'text/plain' not in data:
        try:
            text_repr = repr(obj)
        except Exception as exc:
            text_repr = f'<repr error: {type(exc).__name__}: {exc}>'
        if omitted_large_image:
            text_repr = f'{text_repr}\n[Image output omitted: exceeds 10 MiB limit]'
        data['text/plain'] = _truncate_text(text_repr)

    return data, metadata


def _emit_display(data, metadata=None):
    if current_run_id is None:
        return
    emit({
        'type': 'display_data',
        'runId': current_run_id,
        'data': data,
        'metadata': metadata if isinstance(metadata, dict) else {},
    })


def piframe_display(*objs, raw=False, metadata=None, **_kwargs):
    """Display one or more objects as rich display_data outputs."""
    extra_meta = metadata if isinstance(metadata, dict) else {}
    for obj in objs:
        if raw and isinstance(obj, dict):
            data = {}
            for mime, val in obj.items():
                if isinstance(mime, str):
                    encoded = _encode_mime_value(mime, val)
                    if encoded is not None:
                        data[mime] = encoded
            if data:
                _emit_display(data, extra_meta)
        else:
            data, obj_meta = extract_mime_bundle(obj)
            merged_meta = dict(obj_meta)
            merged_meta.update(extra_meta)
            _emit_display(data, merged_meta)


namespace['display'] = piframe_display


def _install_ipython_shim():
    """Install a lightweight IPython.display shim ONLY if real IPython is not installed."""
    if importlib.util.find_spec('IPython') is not None:
        return False

    ipython_mod = types.ModuleType('IPython')
    ipython_mod.__spec__ = importlib.machinery.ModuleSpec('IPython', None, is_package=True)
    ipython_mod.__path__ = []
    display_mod = types.ModuleType('IPython.display')
    display_mod.__spec__ = importlib.machinery.ModuleSpec('IPython.display', None)

    class _DisplayObject:
        def __init__(self, data=None, **_kwargs):
            self.data = data

        def __repr__(self):
            return f'<{type(self).__name__} object>'

    class HTML(_DisplayObject):
        def _repr_html_(self):
            return '' if self.data is None else str(self.data)

    class Markdown(_DisplayObject):
        def _repr_markdown_(self):
            return '' if self.data is None else str(self.data)

    class Latex(_DisplayObject):
        def _repr_latex_(self):
            return '' if self.data is None else str(self.data)

    class SVG(_DisplayObject):
        def _repr_svg_(self):
            return '' if self.data is None else str(self.data)

    class Image(_DisplayObject):
        def __init__(self, data=None, filename=None, format='png', **_kwargs):
            super().__init__(data)
            self.format = (format or 'png').lower()
            if data is None and filename is not None:
                with open(filename, 'rb') as f:
                    self.data = f.read()

        def _repr_png_(self):
            if self.format == 'png':
                return self.data
            return None

        def _repr_jpeg_(self):
            if self.format in ('jpg', 'jpeg'):
                return self.data
            return None

    class JSON(_DisplayObject):
        def _repr_json_(self):
            return self.data

    def clear_output(*_args, **_kwargs):
        pass

    display_mod.display = piframe_display
    display_mod.HTML = HTML
    display_mod.Markdown = Markdown
    display_mod.Latex = Latex
    display_mod.SVG = SVG
    display_mod.Image = Image
    display_mod.JSON = JSON
    display_mod.clear_output = clear_output

    ipython_mod.display = display_mod
    sys.modules['IPython'] = ipython_mod
    sys.modules['IPython.display'] = display_mod
    return True


def _hook_real_ipython_display():
    """If real IPython.display was imported, route its display() & publish_display_data() calls to our kernel."""
    targets = [
        sys.modules.get('IPython.core.display_functions'),
        sys.modules.get('IPython.display'),
    ]
    for disp_mod in targets:
        if disp_mod is None or getattr(disp_mod, '_piframe_hooked', False):
            continue
        try:
            def _publish(data, metadata=None, **_kwargs):
                if isinstance(data, dict):
                    cleaned = {}
                    for mime, val in data.items():
                        if isinstance(mime, str):
                            encoded = _encode_mime_value(mime, val)
                            if encoded is not None:
                                cleaned[mime] = encoded
                    if cleaned:
                        _emit_display(cleaned, metadata)

            if hasattr(disp_mod, 'publish_display_data'):
                disp_mod.publish_display_data = _publish
            if hasattr(disp_mod, 'display'):
                disp_mod.display = piframe_display
            setattr(disp_mod, '_piframe_hooked', True)
        except Exception:
            pass


def _install_ipython_import_hook():
    """Intercept imports of real IPython.display / display_functions so display() works immediately."""
    if importlib.util.find_spec('IPython') is None:
        return

    class _PiframeIPythonHook(importlib.abc.MetaPathFinder):
        _in_progress = set()

        def find_spec(self, fullname, path, target=None):
            if fullname not in ('IPython.display', 'IPython.core.display_functions'):
                return None
            if fullname in self._in_progress:
                return None
            self._in_progress.add(fullname)
            try:
                spec = importlib.util.find_spec(fullname)
                if spec is None or spec.loader is None:
                    return None
                orig_loader = spec.loader

                class _WrappedLoader(importlib.abc.Loader):
                    def create_module(self, mod_spec):
                        if hasattr(orig_loader, 'create_module'):
                            return orig_loader.create_module(mod_spec)
                        return None

                    def exec_module(self, module):
                        orig_loader.exec_module(module)
                        _hook_real_ipython_display()

                spec.loader = _WrappedLoader()
                return spec
            finally:
                self._in_progress.discard(fullname)

    sys.meta_path.insert(0, _PiframeIPythonHook())


if not _install_ipython_shim():
    _install_ipython_import_hook()


def _install_plt_show_hook(plt):
    if getattr(plt, '_piframe_show_hooked', False):
        return
    try:
        def _piframe_show(*_args, **_kwargs):
            if current_run_id is not None:
                flush_matplotlib(current_run_id)

        plt.show = _piframe_show
        setattr(plt, '_piframe_show_hooked', True)
    except Exception:
        pass


def flush_matplotlib(run_id):
    """Capture any open Matplotlib figures as PNG display_data and close them."""
    plt = sys.modules.get('matplotlib.pyplot')
    if plt is None:
        return
    _install_plt_show_hook(plt)
    try:
        fignums = list(plt.get_fignums())
    except Exception:
        return
    for num in fignums:
        try:
            fig = plt.figure(num)
            buf = io.BytesIO()
            fig.savefig(buf, format='png', bbox_inches='tight', dpi=144)
            png_bytes = buf.getvalue()
            if png_bytes:
                b64 = base64.b64encode(png_bytes).decode('ascii')
                if len(b64) <= MAX_IMAGE_BASE64_BYTES:
                    size = fig.get_size_inches()
                    emit({
                        'type': 'display_data',
                        'runId': run_id,
                        'data': {
                            'image/png': b64,
                            'text/plain': f'<Figure size {size[0]:.0f}x{size[1]:.0f}>',
                        },
                        'metadata': {},
                    })
                else:
                    emit({
                        'type': 'display_data',
                        'runId': run_id,
                        'data': {'text/plain': '[Image output omitted: exceeds 10 MiB limit]'},
                        'metadata': {},
                    })
        except Exception:
            pass
        finally:
            try:
                plt.close(num)
            except Exception:
                pass


def _run_subprocess_streaming(cmd, shell=False):
    proc = subprocess.Popen(cmd, shell=shell)
    try:
        while True:
            rc = proc.poll()
            if rc is not None:
                return rc
            time.sleep(0.02)
    except KeyboardInterrupt:
        try:
            proc.send_signal(signal.SIGINT)
            proc.wait(timeout=1.0)
        except Exception:
            try:
                proc.terminate()
                proc.wait(timeout=1.0)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass
        raise


def _piframe_run_pip(arg_str):
    args = shlex.split(arg_str)
    rc = _run_subprocess_streaming([sys.executable, '-m', 'pip', *args], shell=False)
    if rc != 0:
        sys.stderr.write(f'pip exited with status {rc}\n')
        sys.stderr.flush()
    return rc


def _piframe_run_shell(cmd_str):
    rc = _run_subprocess_streaming(cmd_str, shell=True)
    if rc != 0:
        sys.stderr.write(f'Command exited with status {rc}\n')
        sys.stderr.flush()
    return rc


namespace['__piframe_run_pip__'] = _piframe_run_pip
namespace['__piframe_run_shell__'] = _piframe_run_shell


def preprocess_magics(code):
    """Transform top-level `%pip ...` and `!cmd` lines 1:1 while preserving line numbers."""
    lines = code.splitlines(keepends=True)
    transformed = []
    changed = False
    in_triple = None

    for line in lines:
        ending = '\n' if line.endswith('\n') else ''
        body = line[:-1] if ending else line

        if in_triple is None:
            if body.startswith('%pip') and (len(body) == 4 or body[4].isspace()):
                arg_str = body[4:].strip()
                transformed.append(f'__piframe_run_pip__({arg_str!r}){ending}')
                changed = True
                continue
            if body.startswith('!') and not body.startswith('!='):
                cmd_str = body[1:].strip()
                transformed.append(f'__piframe_run_shell__({cmd_str!r}){ending}')
                changed = True
                continue

        # Track triple-quoted multiline string boundaries conservatively.
        idx = 0
        while idx < len(body):
            ch = body[idx]
            if in_triple is None:
                if ch == '#':
                    break
                if body[idx:idx + 3] in ('"""', "'''"):
                    in_triple = body[idx:idx + 3]
                    idx += 3
                    continue
            else:
                if ch == '\\':
                    idx += 2
                    continue
                if body[idx:idx + 3] == in_triple:
                    in_triple = None
                    idx += 3
                    continue
            idx += 1

        transformed.append(line)

    if not changed:
        return code, False
    return ''.join(transformed), True


def ends_with_semicolon(code):
    """Return True if the last meaningful Python token in code is ';' (suppressing result)."""
    last_tok = None
    try:
        for tok in tokenize.generate_tokens(io.StringIO(code).readline):
            if tok.type in (
                tokenize.NL,
                tokenize.NEWLINE,
                tokenize.COMMENT,
                tokenize.ENDMARKER,
                tokenize.INDENT,
                tokenize.DEDENT,
                tokenize.ENCODING,
            ):
                continue
            last_tok = tok
    except tokenize.TokenError:
        return False
    return last_tok is not None and last_tok.type == tokenize.OP and last_tok.string == ';'


def format_user_traceback(exc):
    """Format exception traceback, stripping internal worker frames at the top."""
    tb = exc.__traceback__
    while tb is not None and os.path.abspath(tb.tb_frame.f_code.co_filename) == worker_file:
        tb = tb.tb_next
    formatted = traceback.format_exception(type(exc), exc, tb)
    lines = []
    for chunk in formatted:
        lines.extend(chunk.splitlines())
    return lines


class StreamBudget:
    """Shared byte budget across stdout/stderr capture threads for one cell run."""

    def __init__(self, max_bytes):
        self.remaining = max_bytes
        self.truncated = False
        self.lock = threading.Lock()

    def consume(self, text):
        raw = text.encode('utf-8', errors='replace')
        with self.lock:
            if self.remaining <= 0:
                if not self.truncated:
                    self.truncated = True
                    return '\n... [output truncated]\n'
                return ''
            if len(raw) <= self.remaining:
                self.remaining -= len(raw)
                return text
            clipped = raw[:self.remaining].decode('utf-8', errors='ignore')
            self.remaining = 0
            self.truncated = True
            return clipped + '\n... [output truncated]\n'


def capture_stream(fd, name, run_id, budget):
    decoder = codecs.getincrementaldecoder('utf-8')('replace')
    with os.fdopen(fd, 'rb', buffering=0) as stream:
        while True:
            chunk = stream.read(8192)
            if not chunk:
                break
            text = decoder.decode(chunk)
            if text:
                bounded = budget.consume(text)
                if bounded:
                    emit({'type': 'stream', 'runId': run_id, 'name': name, 'text': bounded})
        tail = decoder.decode(b'', final=True)
        if tail:
            bounded = budget.consume(tail)
            if bounded:
                emit({'type': 'stream', 'runId': run_id, 'name': name, 'text': bounded})


def execute_run(request):
    global future_flags, execution_counter, current_run_id

    run_id = request['runId']
    code = request.get('code', '')
    filename = request.get('filename', '<cell>')
    req_count = request.get('executionCount')
    if isinstance(req_count, int) and req_count > 0:
        execution_counter = req_count
    else:
        execution_counter += 1
    exec_count = execution_counter
    current_run_id = run_id

    # Hook already-imported plt/IPython before cell starts.
    if 'matplotlib.pyplot' in sys.modules:
        _install_plt_show_hook(sys.modules['matplotlib.pyplot'])
    _hook_real_ipython_display()

    linecache.cache[filename] = (len(code), None, code.splitlines(True), filename)
    budget = StreamBudget(MAX_STREAM_BYTES)
    saved = [os.dup(1), os.dup(2)]
    readers = []
    for fd, name in [(1, 'stdout'), (2, 'stderr')]:
        read_fd, write_fd = os.pipe()
        os.dup2(write_fd, fd)
        os.close(write_fd)
        thread = threading.Thread(
            target=capture_stream,
            args=(read_fd, name, run_id, budget),
            daemon=True,
        )
        thread.start()
        readers.append(thread)

    status = 'ok'
    try:
        effective_code = code
        try:
            tree = compile(
                effective_code,
                filename,
                'exec',
                flags=future_flags | ast.PyCF_ONLY_AST,
                dont_inherit=True,
            )
        except SyntaxError:
            transformed, changed = preprocess_magics(code)
            if not changed:
                raise
            effective_code = transformed
            linecache.cache[filename] = (
                len(effective_code),
                None,
                effective_code.splitlines(True),
                filename,
            )
            tree = compile(
                effective_code,
                filename,
                'exec',
                flags=future_flags | ast.PyCF_ONLY_AST,
                dont_inherit=True,
            )

        compiled = compile(tree, filename, 'exec', flags=future_flags, dont_inherit=True)
        for name in __future__.all_feature_names:
            future_flags |= compiled.co_flags & getattr(__future__, name).compiler_flag

        suppress_result = ends_with_semicolon(effective_code)
        if not suppress_result and tree.body and isinstance(tree.body[-1], ast.Expr):
            last_expr = tree.body.pop()
            if tree.body:
                exec(
                    compile(tree, filename, 'exec', flags=future_flags, dont_inherit=True),
                    namespace,
                )
            # Hook IPython/matplotlib if they were imported earlier in this cell.
            _hook_real_ipython_display()
            if 'matplotlib.pyplot' in sys.modules:
                _install_plt_show_hook(sys.modules['matplotlib.pyplot'])

            result = eval(
                compile(ast.Expression(last_expr.value), filename, 'eval', flags=future_flags, dont_inherit=True),
                namespace,
            )
            if result is not None:
                if '__' in namespace:
                    namespace['___'] = namespace['__']
                if '_' in namespace:
                    namespace['__'] = namespace['_']
                namespace['_'] = result
                namespace[f'_{exec_count}'] = result
                oh = namespace.get('_oh')
                if isinstance(oh, dict):
                    oh[exec_count] = result
                # Flush stdout/stderr before emitting execute_result so ordering is natural.
                sys.stdout.flush()
                sys.stderr.flush()
                data, metadata = extract_mime_bundle(result)
                emit({
                    'type': 'execute_result',
                    'runId': run_id,
                    'execution_count': exec_count,
                    'data': data,
                    'metadata': metadata,
                })
        else:
            exec(compiled, namespace)

        # Flush any open matplotlib figures produced during the cell.
        flush_matplotlib(run_id)
        _hook_real_ipython_display()
    except KeyboardInterrupt as exc:
        status = 'error'
        emit({
            'type': 'error',
            'runId': run_id,
            'ename': 'KeyboardInterrupt',
            'evalue': str(exc),
            'traceback': format_user_traceback(exc),
        })
    except BaseException as exc:
        status = 'error'
        emit({
            'type': 'error',
            'runId': run_id,
            'ename': type(exc).__name__,
            'evalue': str(exc),
            'traceback': format_user_traceback(exc),
        })
    finally:
        current_run_id = None
        try:
            sys.stdout.flush()
            sys.stderr.flush()
        except BaseException:
            pass
        for fd, original in zip((1, 2), saved):
            try:
                os.dup2(original, fd)
            finally:
                os.close(original)
        for thread in readers:
            thread.join(timeout=0.5)

    emit({
        'type': 'done',
        'runId': run_id,
        'status': status,
        'execution_count': exec_count,
    })


emit({'type': 'ready'})

while True:
    try:
        line = requests.readline()
    except KeyboardInterrupt:
        # Ignore stray SIGINT while idle between cells so the worker stays alive.
        continue
    if not line:
        break
    stripped = line.strip()
    if not stripped:
        continue
    request = json.loads(stripped)
    req_type = request.get('type', 'run')
    if req_type == 'run':
        execute_run(request)
