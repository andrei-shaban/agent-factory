"""Инспекция интерфейса ag-ui-protocol. Запуск: python inspect_ag_ui.py"""
import sys

print("Python:", sys.version)
print()

try:
    import ag_ui
    print("ag-ui version:", getattr(ag_ui, "__version__", "n/a"))
    print("ag-ui location:", ag_ui.__file__)
except ImportError:
    print("ERROR: ag_ui не установлен. Выполни: pip install ag-ui-protocol==1.0.0")
    sys.exit(1)

print()
print("=" * 60)
print("EVENTS (EventType enum)")
print("=" * 60)
try:
    from ag_ui.core import EventType
    for e in EventType:
        print(f"  {e.name:30s} = '{e.value}'")
except Exception as ex:
    print("ERROR:", ex)

print()
print("=" * 60)
print("RunAgentInput fields")
print("=" * 60)
try:
    from ag_ui.core import RunAgentInput
    for name, info in RunAgentInput.model_fields.items():
        print(f"  {name:25s} alias={getattr(info, 'alias', None)!r}")
except Exception as ex:
    print("ERROR:", ex)

print()
print("=" * 60)
print("Event classes (all *Event exports)")
print("=" * 60)
try:
    import ag_ui.core as core
    classes = [n for n in dir(core) if n.endswith("Event") and not n.startswith("_")]
    for c in sorted(classes):
        print(f"  {c}")
except Exception as ex:
    print("ERROR:", ex)

print()
print("=" * 60)
print("Encoder / helpers")
print("=" * 60)
try:
    from ag_ui.encoder import EventEncoder
    print("  EventEncoder: OK")
    print("  methods:", [m for m in dir(EventEncoder) if not m.startswith("_")])
except ImportError as ex:
    print("  EventEncoder NOT available:", ex)
except Exception as ex:
    print("  EventEncoder ERROR:", ex)

print()
print("=" * 60)
print("RUN_FINISHED.outcome shape")
print("=" * 60)
try:
    from ag_ui.core import RunFinishedEvent, RunAgentFinishedEvent
    print("  RunFinishedEvent fields:", list(RunFinishedEvent.model_fields.keys()))
    print("  RunAgentFinishedEvent fields:", list(RunAgentFinishedEvent.model_fields.keys()))
except Exception as ex:
    print("  ERROR:", ex)
    # fallback: пробуем другие варианты именования
    try:
        import ag_ui.core as core
        candidates = [n for n in dir(core) if "inish" in n and "Event" in n]
        print("  candidates:", candidates)
    except Exception:
        pass