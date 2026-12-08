import { wrapAngle, type Sample, type SimulationEvent } from "../src/contracts.ts";
import { makeGraph, type Series } from "./canvas.ts";
import { DEG, type Run } from "./experiment.ts";
import { byId } from "./fields.ts";

export const limits = {
  force: "Предел силы", speed: "Предел скорости", acceleration: "Предел разгона",
  "left-switch": "Левый концевик", "right-switch": "Правый концевик",
  "left-block": "Блокировка движения влево", "right-block": "Блокировка движения вправо",
  "rail-left": "Левый физический край", "rail-right": "Правый физический край",
};
export const phases = { "open-loop": "Без удержания", hold: "Удержание", "swing-up": "Подъём" };
export const format = (value: number, digits = 3) => value.toLocaleString("ru-RU", { minimumFractionDigits: digits, maximumFractionDigits: digits });

export function eventDescription(event: SimulationEvent) {
  switch (event.kind) {
    case "limit": return limits[event.limit];
    case "disturbance": return event.active ? "Начало возмущения" : "Конец возмущения";
    case "phase": return phases[event.phase];
    case "error": return event.message;
  }
}

export function readings(parent: HTMLElement, names: readonly string[]) {
  return names.map((name) => {
    const tile = document.createElement("div");
    tile.className = "reading";
    const title = document.createElement("span");
    title.textContent = name;
    const value = document.createElement("output");
    tile.append(title, value);
    parent.append(tile);
    return value;
  });
}

const series = (label: string, value: (sample: Sample) => number, color = "#6de6bd"): Series => ({ label, value, color });
export function buildGraphs(model: "theory" | "stand", velocityCommand: boolean) {
  const parent = byId("graphs");
  parent.replaceChildren();
  const graph = (title: string, unit: string, ...lines: Series[]) => makeGraph(parent, title, unit, lines);
  const motion = (title: string, unit: string, state: (sample: Sample) => number, measured: (sample: Sample) => number) => graph(title, unit,
    series(model === "stand" ? "Фактические" : title, state),
    ...(model === "stand" ? [series("Датчик", measured, "#82b8ff")] : []));
  const common = [
    motion("Положение каретки", "м", s => s.state.x, s => s.observation.x),
    motion("Скорость каретки", "м/с", s => s.state.v, s => s.observation.v),
    motion("Угол маятника", "°", s => wrapAngle(s.state.phi) * DEG, s => s.observation.phi * DEG),
    motion("Угловая скорость", "°/с", s => s.state.omega * DEG, s => s.observation.omega * DEG),
  ];
  if (model === "theory") return common.concat([
    graph("Горизонтальная сила", "Н", series("Рука", s => s.disturbance.force, "#f7c77b"),
      series("Команда", s => s.command.value, "#82b8ff"), series("Фактическая", s => s.applied.appliedForce ?? 0)),
    graph("Ручной момент", "Н·м", series("Момент", s => s.disturbance.torque, "#f7c77b")),
  ]);
  return common.concat([
    velocityCommand ? graph("Команда и скорость привода", "м/с", series("Команда", s => s.command.value, "#82b8ff"),
      series("После ограничения", s => s.applied.targetVelocity ?? 0, "#f7c77b"), series("Фактическая", s => s.state.v)) :
      graph("Команда и разгон привода", "м/с²", series("Команда", s => s.command.value, "#82b8ff"),
        series("Фактический", s => s.applied.cartAcceleration)),
    graph("Концевики", "0 / 1", series("Левый", s => Number(s.observation.leftLimit), "#f7c77b"),
      series("Правый", s => Number(s.observation.rightLimit), "#ff9c98")),
    graph("Частота шагов", "микрошаг/с", series("Фактическая", s => s.applied.stepRate ?? 0)),
    graph("Насыщение", "0 / 1", series("Скорость", s => Number(s.applied.limits.includes("speed")), "#82b8ff"),
      series("Разгон", s => Number(s.applied.limits.includes("acceleration")), "#f7c77b")),
  ]);
}

export function download(name: string, text: string, type: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export function standCsv(run: Run) {
  const columns = [
    "t [s]", "x [m]", "v [m/s]", "phi [rad]", "omega [rad/s]", "x_sensor [m]", "v_sensor [m/s]",
    "phi_sensor [rad]", "omega_sensor [rad/s]", "position_source", "left [0/1]", "right [0/1]",
    "command_speed [m/s]", "command_acceleration [m/s^2]", "target_speed [m/s]", "actual_acceleration [m/s^2]",
    "step_rate [microstep/s]", "step_position [microstep]", "disturbance [N*m]", "phase", "limits", "events",
  ];
  const events = new Map<number, string[]>();
  for (const event of run.simulation.events) {
    const description = event.kind === "phase" ? event.phase : event.kind === "limit" ? event.limit :
      event.kind === "error" ? "error: " + event.message : event.active ? "disturbance-start" : "disturbance-end";
    const atTime = events.get(event.time) ?? [];
    atTime.push(description);
    events.set(event.time, atTime);
  }
  const rows = [columns.join(",")];
  const escape = (text: string | undefined) => text === undefined ? "" : '"' + text.replaceAll('"', '""') + '"';
  if (events.has(0)) rows.push(["0", ...Array(columns.length - 2).fill(""), escape(events.get(0)!.join("|"))].join(","));
  for (const s of run.history) {
    const o = s.observation;
    rows.push([
      s.time, s.state.x, s.state.v, wrapAngle(s.state.phi), s.state.omega, o.x, o.v, o.phi, o.omega, o.positionSource, +o.leftLimit, +o.rightLimit,
      s.command.kind === "velocity" ? s.command.value : "", s.command.kind === "acceleration" ? s.command.value : "",
      s.applied.targetVelocity, s.applied.cartAcceleration, s.applied.stepRate, s.applied.stepPosition, s.disturbance.torque,
      s.phase, s.applied.limits.join("|"), escape(events.get(s.time)?.join("|")),
    ].join(","));
  }
  return rows.join("\r\n") + "\r\n";
}
