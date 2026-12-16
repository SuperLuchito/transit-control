"""Interactive offline control panel for the Surgut simulator."""

import json
import os
import shutil
import sys
import time
from bisect import bisect_right
from collections import Counter
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path

from contracts.fixtures import JsonObject

from . import _simulate
from .__main__ import export
from .fleet import generate_surgut_fleet, generate_surgut_showcase

RUNS = Path("data/generated/console")
RATES = (1, 5, 15, 30, 60, 120, 240, 600)
ROUTES = {"surgut-10-forward": "№10 прямой", "surgut-10-return": "№10 обратный", "surgut-demo-loop": "№2 кольцо"}


def number(label: str, default: int, low: int, high: int) -> int:
    while True:
        try:
            value = int(input(f"  {label} [{default}] › ").strip() or default)
            if low <= value <= high:
                return value
        except ValueError:
            pass
        print(f"  Введи целое число от {low} до {high}.")


def configure(choice: str) -> JsonObject:
    if choice == "1":
        return generate_surgut_showcase()
    if choice == "2":
        return generate_surgut_fleet(vehicles=100, trips=200)
    print("  Enter оставляет значение в скобках.")
    vehicles = number("Автобусы", 10, 1, 200)
    return generate_surgut_fleet(
        vehicles=vehicles,
        trips=number("Всего рейсов", 2 * vehicles, vehicles, 400),
        headway_s=number("Интервал выпуска, с", 120, 1, 3600),
        sample_interval_s=number("Шаг GPS, с", 10, 1, 300),
        seed=number("Seed", 42, 0, 2**31 - 1),
    )


def bar(done: int, total: int) -> str:
    n = 20 * done // total
    return f"[{'█' * n}{'·' * (20 - n)}] {100 * done // total:3d}%"


@contextmanager
def keyboard():
    """Read single keys without Enter, restoring the terminal even on Ctrl+C."""
    if not (sys.stdin.isatty() and sys.stdout.isatty()):
        yield None
        return
    if os.name == "nt":
        import msvcrt

        def poll(timeout):
            if not msvcrt.kbhit():
                time.sleep(timeout)
            return msvcrt.getwch() if msvcrt.kbhit() else ""

        yield poll
        return

    import select
    import termios
    import tty

    fd = sys.stdin.fileno()
    original = termios.tcgetattr(fd)
    try:
        tty.setcbreak(fd)
        yield lambda timeout: os.read(fd, 1).decode("ascii", "ignore") if select.select([fd], [], [], timeout)[0] else ""
    finally:
        termios.tcsetattr(fd, termios.TCSADRAIN, original)


def calculate(request: JsonObject) -> Path:
    total = len(request["plans"])
    start = time.monotonic()
    print("\n  SIM v2   Подготовка маршрутов   ·   Пробел пауза   Q отмена   Ctrl+C отмена", flush=True)
    with keyboard() as poll:
        def progress(done: int, packets: int) -> None:
            line = f"  {bar(done, total)}  Рейсы {done}/{total}  GPS {packets}  {time.monotonic()-start:.1f} с"
            print(line, end="\r" if poll else "\n", flush=True)
            if poll:
                key = poll(0)
                if key == " ":
                    print("\n  Пауза. Пробел продолжить   Q отмена", flush=True)
                    while (key := poll(0.2)) not in (" ", "q", "Q"):
                        pass
                if key.lower() == "q":
                    raise KeyboardInterrupt

        result = _simulate(request, on_trip=progress)
    print("\n  Сохранение планов, журнала GPS и эталона QA…", flush=True)
    stamp = datetime.now().strftime("%Y-%m-%d_%H-%M-%S_%f")
    folder = RUNS / f"{stamp}_{request['config']['vehicle_count']}bus_{total}trips"
    export(folder, request, result)
    print(f"  Готово за {time.monotonic() - start:.2f} с")
    return folder


def replay(packets: list[JsonObject], start: datetime) -> None:
    if not packets:
        print("  Нет доставленных пакетов.")
        return
    times = [datetime.fromisoformat(p["received_at"]).timestamp() for p in packets]
    clock = start.timestamp()
    end = times[-1]
    rate = RATES.index(120)
    paused = False
    with keyboard() as poll:
        if not poll:
            print("  Для воспроизведения нужен интерактивный терминал.")
            return
        last = time.monotonic()
        print("\033[2J", end="")
        while True:
            now = time.monotonic()
            if not paused:
                clock = min(end, clock + (now - last) * RATES[rate])
            last = now
            count = bisect_right(times, clock)
            local = datetime.fromtimestamp(clock, start.tzinfo)
            state = "ПАУЗА" if paused else "ПОВТОР"
            size = shutil.get_terminal_size()
            lines = [
                f"  СУРГУТ   {state}   {local:%d.%m %H:%M:%S}   ×{RATES[rate]}",
                f"  {bar(count, len(times))}  Доставлено {count}/{len(times)}",
                "  Пробел пауза   +/- скорость   J/L ±5 мин   Q назад",
                "",
                "  Приём     Замер     Автобус   км/ч     Широта     Долгота",
            ]
            for packet in packets[max(0, count - min(12, max(1, size.lines - 7))):count]:
                obs = packet["observation"]
                lon, lat = obs["position"]
                received = datetime.fromisoformat(packet["received_at"]).astimezone(start.tzinfo)
                measured = datetime.fromisoformat(obs["measured_at"]).astimezone(start.tzinfo)
                lines.append(f"  {received:%H:%M:%S}  {measured:%H:%M:%S}  {obs['vehicle_id']:<8} "
                             f"{obs['speed_kmh']:5.1f}   {lat:9.5f}  {lon:10.5f}")
            print("\033[H" + "\n".join(line[:size.columns-1] + "\033[K" for line in lines) + "\033[J", flush=True)
            if count == len(times):
                print("  Журнал воспроизведён полностью.")
                return
            key = poll(0.1).lower()
            while paused and not key:
                key = poll(0.2).lower()
                last = time.monotonic()
            if key == "q":
                return
            if key == " ":
                paused = not paused
            elif key in ("+", "=", "-"):
                rate = max(0, min(len(RATES) - 1, rate + (-1 if key == "-" else 1)))
            elif key in ("j", "l"):
                clock = min(end, max(start.timestamp(), clock + (300 if key == "l" else -300)))


def report(folder: Path, trips: int) -> None:
    from backend.analysis import analyze

    index = number("Номер рейса", min(3, trips), 1, trips)
    path = folder / f"trip-{index:02d}" / "analysis-input.json"
    data = json.loads(path.read_text(encoding="utf-8"))
    result = analyze(data)
    assessment = result["assessment"]
    verdict = "ЗАЧЁТ" if assessment["verdict"] == "pass" else "НЕЗАЧЁТ"
    route = data["plan"]["route_id"]
    print(f"\n  MATH   {assessment['vehicle_id']}   {ROUTES.get(route, route)}   {verdict}")
    print(f"  Правила {assessment['rules_revision']}   ·   Доставок {len(data['observations'])}")
    for reason in assessment["reasons"]:
        print(f"  {reason}")
    for event in result["events"]:
        if event["kind"] == "route_deviation":
            print(f"  Сход с маршрута   {event['duration_s']:.0f} с   до {event['max_distance_m']:.0f} м")


def results(folder: Path) -> None:
    request = json.loads((folder / "simulation-input.json").read_text(encoding="utf-8"))
    with (folder / "telemetry.ndjson").open(encoding="utf-8") as stream:
        packets = [json.loads(line) for line in stream]
    config = request["config"]
    start = datetime.fromisoformat(config["model_start_at"])
    trips = len(request["plans"])
    unique = len({p["observation"]["observation_id"] for p in packets})
    print(f"\n  СУРГУТ   ·   {config['inputs']['simulator']}   ·   seed {config['seed']}   ·   GPS каждые {config['sample_interval_s']:g} с")
    print(f"  Автобусы {config['vehicle_count']}   Рейсы {trips}   Доставки {len(packets)}   Повторы {len(packets)-unique}")
    print(f"  Старт {start:%d.%m.%Y %H:%M:%S %z}")
    print(f"  Файлы → {folder}")
    counts = Counter(p["observation"]["trip_id"] for p in packets)
    buses = {p["observation"]["trip_id"]: p["observation"]["vehicle_id"] for p in packets}
    print("\n  Рейс   Автобус   Маршрут         Доставки GPS")
    for i, plan in enumerate(request["plans"][:8], 1):
        trip, route = plan["trip_id"], plan["route_id"]
        print(f"  {i:>4}   {buses.get(trip, '–'):<8}  {ROUTES.get(route, route):<16} {counts[trip]:>5}")
    if trips > 8:
        print(f"  … и ещё {trips - 8}. Для разбора доступны все рейсы с 1 по {trips}.")
    while True:
        choice = input("\n  1 Повтор GPS   2 Разбор рейса MATH   0 В меню  › ").strip()
        if choice == "0":
            return
        if choice == "1":
            replay(packets, start)
        elif choice == "2":
            report(folder, trips)


def history() -> None:
    folders = sorted((p.parent for p in RUNS.glob("*/telemetry.ndjson")), reverse=True)[:10]
    if not folders:
        print("  Сохранённых запусков пока нет.")
        return
    for i, folder in enumerate(folders, 1):
        print(f"  {i:2}  {folder.name}")
    selection = number("Открыть прогон, 0 назад", 1, 0, len(folders))
    if selection:
        results(folders[selection - 1])


def main() -> None:
    while True:
        try:
            print("\n  TRANSIT CONTROL   /   SIM v2   /   СУРГУТ")
            print("  ─────────────────────────────────────────────────────────")
            print("  1   Демо           4 автобуса · пробка, сбои GPS, объезд")
            print("  2   Большой парк   100 автобусов · 200 рейсов")
            print("  3   Свой парк      автобусы, рейсы, интервал, GPS, seed")
            print("  4   История        последние 10 запусков")
            print("  0   Выход")
            choice = input("\n  Выбор [1] › ").strip().lower() or "1"
            if choice in ("0", "q"):
                return
            if choice == "4":
                history()
            elif choice in ("1", "2", "3"):
                results(calculate(configure(choice)))
        except EOFError:
            return
        except KeyboardInterrupt:
            print("\n  Возврат в меню.")
        except (OSError, ValueError, OverflowError, KeyError) as error:
            print(f"\n  Ошибка SIM · {error}")


if __name__ == "__main__":
    main()
