import type { Controller, ControlInput, StandCommand } from "../contracts.ts";

export const formulaInputs = {
  x: "м", v: "м/с", phi: "рад", omega: "рад/с", left: "0/1", right: "0/1",
  dt: "с", t: "с", target: "м",
} as const;
type InputName = keyof typeof formulaInputs;
type Expression =
  | { kind: "number"; value: number }
  | { kind: "variable"; name: string }
  | { kind: "unary"; op: string; right: Expression }
  | { kind: "binary"; op: string; left: Expression; right: Expression }
  | { kind: "conditional"; condition: Expression; yes: Expression; no: Expression }
  | { kind: "function"; name: string; args: Expression[] };

const binary = new Map([
  ["||", 1], ["&&", 2], ["==", 3], ["!=", 3], ["<", 4], ["<=", 4], [">", 4], [">=", 4],
  ["+", 5], ["-", 5], ["*", 6], ["/", 6], ["%", 6], ["^", 7],
]);
const functions = {
  abs: { arity: 1, fn: Math.abs }, sin: { arity: 1, fn: Math.sin }, cos: { arity: 1, fn: Math.cos },
  sqrt: { arity: 1, fn: Math.sqrt }, sign: { arity: 1, fn: Math.sign },
  min: { arity: 2, fn: Math.min }, max: { arity: 2, fn: Math.max },
  clamp: { arity: 3, fn: (x: number, min: number, max: number) => Math.min(max, Math.max(min, x)) },
} as const;
type FunctionName = keyof typeof functions;
const identifier = /^[a-z][a-z0-9_]{0,31}$/;
const scanner = /\s+|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|[a-z][a-z0-9_]*|<=|>=|==|!=|&&|\|\||[()+\-*/%^<>!?:,]/gy;
const FILE_LIMIT = 16384;
const STEP_LIMIT = 1024;
const EXPRESSION_LIMIT = 192;

function fail(field: string, reason: string): never { throw new SyntaxError(`${field} — ${reason}`); }

function record(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(field, "ожидался объект JSON");
  return value as Record<string, unknown>;
}

function finite(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) fail(field, "ожидалось конечное число");
  return value;
}

function parseExpression(text: unknown, field: string, variables: Set<string>): Expression {
  if (typeof text !== "string" || !text.trim()) fail(field, "требуется формула");
  const tokens: { value: string; index: number }[] = [];
  scanner.lastIndex = 0;
  for (let cursor = 0; cursor < text.length;) {
    const match = scanner.exec(text);
    if (!match) fail(field, `недопустимый символ в позиции ${cursor + 1}`);
    cursor = scanner.lastIndex;
    if (/^\s/.test(match[0])) continue;
    tokens.push({ value: match[0], index: match.index });
    if (tokens.length > EXPRESSION_LIMIT) fail(field, `формула длиннее ${EXPRESSION_LIMIT} токенов`);
  }
  let cursor = 0;
  const peek = () => tokens[cursor]?.value ?? "";
  const problem = (reason: string): never => fail(field, `${reason} (позиция ${(tokens[cursor]?.index ?? text.length) + 1})`);
  const take = (value: string) => {
    if (peek() !== value) return false;
    cursor++;
    return true;
  };
  const require = (value: string) => { if (!take(value)) problem(`ожидалось «${value}»`); };
  function atom(): Expression {
    const token = peek();
    if (take("(")) {
      const value = expression(0);
      require(")");
      return value;
    }
    if (["+", "-", "!"].includes(token)) {
      cursor++;
      return { kind: "unary", op: token, right: expression(7) };
    }
    if (/^[.\d]/.test(token)) {
      cursor++;
      return { kind: "number", value: finite(Number(token), field) };
    }
    if (!identifier.test(token)) return problem("ожидались число, переменная или скобка");
    cursor++;
    if (take("(")) {
      if (!Object.hasOwn(functions, token)) return problem(`неизвестная функция «${token}»`);
      const args: Expression[] = [];
      if (peek() !== ")") {
        do { args.push(expression(0)); } while (take(","));
      }
      require(")");
      if (args.length !== functions[token as FunctionName].arity) return problem(`неверное число аргументов «${token}»`);
      return { kind: "function", name: token, args };
    }
    if (!variables.has(token)) return problem(`неизвестная переменная «${token}»`);
    return { kind: "variable", name: token };
  }
  function expression(minimum: number): Expression {
    let left = atom();
    while ((binary.get(peek()) ?? -1) >= minimum) {
      const op = peek(), precedence = binary.get(op)!;
      cursor++;
      const right = expression(precedence + (op === "^" ? 0 : 1));
      left = { kind: "binary", op, left, right };
    }
    if (minimum === 0 && take("?")) {
      const yes = expression(0);
      require(":");
      left = { kind: "conditional", condition: left, yes, no: expression(0) };
    }
    return left;
  }
  const ast = expression(0);
  if (peek()) problem("лишний токен");
  return ast;
}

function operate(op: string, a: number, b: number): number {
  switch (op) {
    case "+": return a + b;
    case "-": return a - b;
    case "*": return a * b;
    case "/": return a / b;
    case "%": return a % b;
    case "^": return a ** b;
    case "<": return Number(a < b);
    case "<=": return Number(a <= b);
    case ">": return Number(a > b);
    case ">=": return Number(a >= b);
    case "==": return Number(a === b);
    case "!=": return Number(a !== b);
    default: throw new Error("Неизвестный оператор");
  }
}

function evaluate(expr: Expression, scope: Record<string, number>, tick: () => void): number {
  tick();
  switch (expr.kind) {
    case "number": return expr.value;
    case "variable": return scope[expr.name];
    case "unary": {
      const right = evaluate(expr.right, scope, tick);
      if (expr.op === "!") return Number(!right);
      return expr.op === "-" ? -right : right;
    }
    case "conditional": return evaluate(evaluate(expr.condition, scope, tick) ? expr.yes : expr.no, scope, tick);
    case "binary": {
      const left = evaluate(expr.left, scope, tick);
      if (expr.op === "&&") return Number(Boolean(left && evaluate(expr.right, scope, tick)));
      if (expr.op === "||") return Number(Boolean(left || evaluate(expr.right, scope, tick)));
      const result = operate(expr.op, left, evaluate(expr.right, scope, tick));
      if (!Number.isFinite(result)) throw new RangeError("результат операции не является конечным числом");
      return result;
    }
    case "function": {
      const fn = functions[expr.name as FunctionName].fn as (...args: number[]) => number;
      const result = fn(...expr.args.map(arg => evaluate(arg, scope, tick)));
      if (!Number.isFinite(result)) throw new RangeError("результат функции не является конечным числом");
      return result;
    }
  }
}

export interface CompiledFormula {
  readonly kind: StandCommand["kind"];
  createController(): Controller<StandCommand>;
}

export function compileFormula(source: string): CompiledFormula {
  if (new TextEncoder().encode(source).length > FILE_LIMIT) fail("Файл", "размер превышает 16 КиБ");
  let data: unknown;
  try { data = JSON.parse(source); }
  catch (error) { return fail("JSON", (error as Error).message); }
  const root = record(data, "Файл");
  if (root.version !== 1) fail("version", "поддерживается версия 1");
  if (!Array.isArray(root.inputs) || root.inputs.length > Object.keys(formulaInputs).length) fail("inputs", "ожидался список входов");
  const inputs = new Set<InputName>();
  const variables = new Set<string>();
  for (const entry of root.inputs) {
    if (typeof entry !== "string" || !Object.hasOwn(formulaInputs, entry) || inputs.has(entry as InputName)) {
      fail("inputs", `неизвестный или повторный вход «${String(entry)}»`);
    }
    inputs.add(entry as InputName);
    variables.add(entry);
  }
  const declare = (name: string, field: string) => {
    if (!identifier.test(name) || Object.hasOwn(formulaInputs, name) || Object.hasOwn(functions, name) || variables.has(name)) {
      fail(field, `зарезервированное, повторное или недопустимое имя «${name}»`);
    }
    variables.add(name);
  };
  const params = Object.entries(record(root.parameters ?? {}, "parameters"));
  const slots = Object.entries(record(root.memory ?? {}, "memory"));
  if (params.length > 20 || slots.length > 12) fail("parameters / memory", "разрешено до 20 параметров и 12 переменных памяти");
  const parameters = params.map(([name, value]) => {
    const field = "parameters." + name;
    declare(name, field);
    return [name, finite(value, field)] as const;
  });
  for (const [name] of slots) declare(name, "memory." + name);
  const memory = slots.map(([name, value]) => {
    const field = "memory." + name, slot = record(value, field);
    return {
      name, initial: finite(slot.initial, field + ".initial"),
      update: parseExpression(slot.update, field + ".update", variables),
    };
  });
  const command = record(root.command, "command");
  const { kind } = command;
  if (kind !== "velocity" && kind !== "acceleration") fail("command.kind", "укажите velocity или acceleration");
  const expectedUnit = kind === "velocity" ? "m/s" : "m/s^2";
  if (command.unit !== expectedUnit) fail("command.unit", `для ${kind} ожидается ${expectedUnit}`);
  const output = parseExpression(command.expression, "command.expression", variables);
  return {
    kind,
    createController() {
      let state: Record<string, number>;
      const reset = () => { state = Object.fromEntries(memory.map(({ name, initial }) => [name, initial])); };
      reset();
      function update({ observation, targetX, period, time }: ControlInput) {
        const { x, v, phi, omega, leftLimit, rightLimit } = observation;
        const available = { x, v, phi, omega, left: +leftLimit, right: +rightLimit, dt: period, t: time, target: targetX };
        const scope: Record<string, number> = Object.assign(Object.create(null), Object.fromEntries(parameters), state);
        for (const input of inputs) scope[input] = available[input];
        let remaining = STEP_LIMIT;
        const tick = () => { if (--remaining < 0) throw new RangeError("превышен лимит вычислений за такт"); };
        let field = "command.expression";
        try {
          const value = evaluate(output, scope, tick);
          const next = Object.fromEntries(memory.map(({ name, update }) => {
            field = `memory.${name}.update`;
            return [name, evaluate(update, scope, tick)];
          }));
          state = next;
          return { phase: "open-loop" as const, command: { kind, value } };
        } catch (error) {
          throw new RangeError(`${field}, t = ${time.toFixed(3)} с — ${(error as Error).message}`);
        }
      }
      return { reset, update };
    },
  };
}
