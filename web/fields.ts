export function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

export interface NumberField {
  id: string;
  label: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
}

export function numberFields(parent: HTMLElement, fields: readonly NumberField[]) {
  parent.replaceChildren();
  for (const { id, label, value, min, max, step, disabled } of fields) {
    const row = document.createElement("label");
    const input = document.createElement("input");
    input.type = "number";
    input.id = id;
    input.value = String(value);
    input.step = step === undefined ? "any" : String(step);
    input.required = true;
    input.disabled = disabled ?? false;
    if (min !== undefined) input.min = String(min);
    if (max !== undefined) input.max = String(max);
    row.append(label, input);
    parent.append(row);
  }
}

export function checkbox(parent: HTMLElement, id: string, label: string, checked: boolean) {
  const row = document.createElement("label");
  const input = document.createElement("input");
  input.type = "checkbox";
  input.id = id;
  input.checked = checked;
  row.append(label, input);
  parent.prepend(row);
  return input;
}

export function number(id: string) { return byId<HTMLInputElement>(id).valueAsNumber; }
export function checked(id: string) { return byId<HTMLInputElement>(id).checked; }

export function setNumber(id: string, value: number) {
  byId<HTMLInputElement>(id).value = String(Number(value.toPrecision(10)));
}
