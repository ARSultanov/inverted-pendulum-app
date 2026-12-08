import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";

const profile = await mkdtemp(join(tmpdir(), "pendulum-browser-"));
const server = spawn(process.execPath, ["server.ts"], { env: { ...process.env, PORT: "0" } });
let chrome: ReturnType<typeof spawn> | undefined;
let socket: WebSocket | undefined;
async function retry<T>(action: () => T | Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 160; attempt++) {
    try { return await action(); }
    catch (error) { if (attempt === 159) throw error; }
    await sleep(100);
  }
  throw new Error("Timeout");
}
try {
  const [address] = await once(server.stdout!, "data");
  const chromePath = process.env.CHROME ?? (process.platform === "win32" ? "C:/Program Files/Google/Chrome/Application/chrome.exe" : "chromium");
  chrome = spawn(chromePath, [
    "--headless", "--disable-gpu", "--no-first-run", "--disable-background-networking",
    "--remote-debugging-port=0", "--user-data-dir=" + profile, String(address).trim(),
  ], { windowsHide: true });
  chrome.stderr?.resume();
  const port = await retry(async () => (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0]);
  const tabs = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = tabs.find((tab: { type: string }) => tab.type === "page");
  assert(page);
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise<void>((resolve, reject) => {
    socket!.addEventListener("open", () => resolve(), { once: true });
    socket!.addEventListener("error", reject, { once: true });
  });
  let id = 0;
  const pending = new Map<number, (message: any) => void>();
  const errors: string[] = [];
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data);
    pending.get(message.id)?.(message);
    if (message.method === "Runtime.exceptionThrown") {
      errors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
    }
  });
  function send(method: string, params = {}) {
    const messageId = ++id;
    return new Promise<any>((resolve, reject) => {
      pending.set(messageId, (message) => {
        pending.delete(messageId);
        if (message.error) reject(message.error);
        else resolve(message.result);
      });
      socket!.send(JSON.stringify({ id: messageId, method, params }));
    });
  }
  async function evaluate(expression: string) {
    const response = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    assert(!response.exceptionDetails, JSON.stringify(response.exceptionDetails));
    return response.result.value;
  }
  await send("Runtime.enable");
  await retry(async () => assert.equal(await evaluate("document.querySelectorAll('.graph').length"), 6));
  await evaluate("document.querySelector('#step').click()");
  await retry(async () => assert.equal(await evaluate("document.querySelector('#clock').textContent"), "0,001 с"));
  await evaluate(`const control = document.querySelector('#controller');
    control.value = 'swing-up'; control.dispatchEvent(new Event('change'));
    document.querySelector('#speed').value = '4'; document.querySelector('#play').click();`);
  await retry(async () => assert.equal(await evaluate("document.querySelector('#phase').textContent"), "Удержание"));
  await evaluate("document.querySelector('#play').click()");
  await retry(async () => assert.equal(await evaluate("document.querySelector('#phase').textContent"), "Удержание · пауза"));
  await evaluate(`const choose = (id, value) => {
    const field = document.getElementById(id);
    field.value = value;
    field.dispatchEvent(new Event('change'));
  };
  choose('controller', 'lqr'); choose('interaction', 'initial');`);
  const sceneGeometry = () => evaluate(`(async () => {
    const { theoryGeometry } = await import('/web/canvas.ts');
    const { defaultTheory, DEG } = await import('/web/experiment.ts');
    const { mechanics, rail } = defaultTheory();
    const { x, y, width, height } = document.querySelector('#scene').getBoundingClientRect();
    const state = { x: document.querySelector('#initial-x').valueAsNumber, phi: document.querySelector('#initial-phi').valueAsNumber / DEG, v: 0, omega: 0 };
    const geometry = theoryGeometry(width, height, state, mechanics, rail);
    return { x: x + geometry.x, y: y + geometry.y, tipX: x + geometry.tipX, tipY: y + geometry.tipY };
  })()`);
  const mouse = (type: string, x: number, y: number, pressed: boolean) => send("Input.dispatchMouseEvent", {
    type, x, y, button: type === "mouseMoved" ? "none" : "left", buttons: pressed ? 1 : 0, clickCount: 1,
  });
  const drag = async (x: number, y: number, dx: number) => {
    await mouse("mousePressed", x, y, true);
    await mouse("mouseMoved", x + dx, y, true);
    await evaluate("new Promise(resolve => requestAnimationFrame(() => resolve(true)))");
    await mouse("mouseReleased", x + dx, y, false);
  };
  const cart = await sceneGeometry();
  const hit = await evaluate(`document.elementFromPoint(${cart.x}, ${cart.y + 13})?.id`);
  assert.equal(hit, "scene", JSON.stringify(cart));
  await evaluate(`globalThis.pointerTrace = [];
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'lostpointercapture']) {
      document.querySelector('#scene').addEventListener(type, event => {
        pointerTrace.push([type, event.offsetX, event.offsetY, event.buttons]);
      });
    }`);
  await drag(cart.x, cart.y + 13, 30);
  const draggedX = await evaluate("document.querySelector('#initial-x').valueAsNumber");
  assert(draggedX > 0.05, JSON.stringify({ draggedX, cart, trace: await evaluate("pointerTrace") }));
  const rod = await sceneGeometry();
  await drag(rod.tipX, rod.tipY, 20);
  await retry(async () => assert(await evaluate("document.querySelector('#initial-phi').valueAsNumber > 10")));
  await evaluate(`document.querySelector('#initial-x').value = '0';
    document.querySelector('#initial-phi').value = '5';
    choose('interaction', 'disturbance'); document.querySelector('#speed').value = '1';
    document.querySelector('#play').click();`);
  const centre = await sceneGeometry();
  await mouse("mousePressed", centre.x, centre.y + 13, true);
  await mouse("mouseMoved", centre.x + 42, centre.y + 13, true);
  await retry(async () => assert.match(await evaluate("document.querySelector('#event-list').textContent"), /Начало возмущения/));
  await mouse("mouseReleased", centre.x + 42, centre.y + 13, false);
  await retry(async () => assert.match(await evaluate("document.querySelector('#event-list').textContent"), /Конец возмущения/));
  await evaluate("document.querySelector('#play').click()");
  const endState = () => evaluate("document.querySelector('#clock').textContent + document.querySelector('#readings').textContent");
  await retry(async () => assert.match(await evaluate("document.querySelector('#phase').textContent"), /пауза/));
  const original = await endState();
  await evaluate("document.querySelector('#replay').click()");
  await retry(async () => assert.equal(await evaluate("document.querySelector('#message').textContent"), "Повтор прогона завершён."));
  assert.equal(await endState(), original);
  await evaluate("location.hash = '#stand'");
  await retry(async () => assert.equal(await evaluate("document.querySelectorAll('.graph').length"), 8));
  assert.equal(await evaluate("document.querySelector('#scene').dataset.model"), "stand");
  await evaluate(`choose('angle-kind', 'shaft');
  document.querySelector('#angle-raw').value = '120';
  document.querySelector('#calibrate').click();`);
  assert.equal(await evaluate("document.querySelector('#angle-zero').value"), "120");
  for (const side of ["left", "right"]) {
    await evaluate(`choose('scenario', '${side}-switch'); document.querySelector('#play').click();`);
    await retry(async () => {
      assert.equal(await evaluate("document.querySelector('#message').textContent"), "Проверка концевика завершена.");
      assert.equal(await evaluate("document.querySelector('#clock').textContent"), "1,500 с");
    });
    const events = await evaluate("document.querySelector('#event-list').textContent");
    assert.match(events, side === "left" ? /Левый концевик.*Блокировка движения влево/ : /Правый концевик.*Блокировка движения вправо/);
    assert.doesNotMatch(events, /физический край/);
    const state = await evaluate("document.querySelector('#readings output').textContent");
    assert(Math.abs(Number(state.split(" ")[0].replace(",", "."))) < 1, state);
    await evaluate("document.querySelector('#compare').click()");
  }
  assert.equal(await evaluate("document.querySelectorAll('#comparisons tbody tr').length"), 2);
  await evaluate(`choose('scenario', 'none'); choose('controller', 'custom');
    document.querySelector('#formula-example').click();`);
  await retry(async () => assert.match(await evaluate("document.querySelector('#formula-source').value"), /"sum"/));
  await evaluate(`const formula = document.querySelector('#formula-source');
    const upload = (id, name, contents) => {
      const field = document.getElementById(id);
      const transfer = new DataTransfer();
      transfer.items.add(new File([contents], name, { type: 'application/json' }));
      field.files = transfer.files;
      field.dispatchEvent(new Event('change'));
    };
    const save = async (id) => {
      const originalCreate = URL.createObjectURL, originalClick = HTMLAnchorElement.prototype.click;
      let blob;
      URL.createObjectURL = (content) => { blob = content; return 'blob:pendulum-test'; };
      HTMLAnchorElement.prototype.click = () => {};
      try { document.getElementById(id).click(); return await blob.text(); }
      finally { URL.createObjectURL = originalCreate; HTMLAnchorElement.prototype.click = originalClick; }
    };
    const example = formula.value;
    upload('formula-import', 'controller.json', example);
    choose('formula-input', 'true-state');`);
  await retry(async () => assert.match(await evaluate("document.querySelector('#message').textContent"), /Формулы загружены/));
  await evaluate("document.querySelector('#step').click()");
  await retry(async () => assert.match(await evaluate("document.querySelector('#phase').textContent"), /точное состояние/));
  const csv = await evaluate("save('save-csv')");
  assert.match(csv, /command_acceleration \[m\/s\^2\]/);
  const experiment = JSON.parse(await evaluate("save('experiment-export')"));
  assert.equal(experiment.data.formula.input, "true-state");
  await evaluate(`upload('stand-import', 'experiment.json', ${JSON.stringify(JSON.stringify(experiment))})`);
  await retry(async () => assert.equal(await evaluate("document.querySelector('#message').textContent"), "Настройки загружены."));
  await evaluate("document.querySelector('#step').click()");
  await retry(async () => assert.equal(await evaluate("document.querySelector('#clock').textContent"), "0,001 с"));
  assert.equal(await evaluate("save('save-csv')"), csv);
  await evaluate(`document.querySelector('#reset').click();
    formula.value = JSON.stringify({ version: 1, inputs: [], command: { kind: 'velocity', unit: 'm/s', expression: '1 / 0' } });
    document.querySelector('#step').click();`);
  await retry(async () => assert.match(await evaluate("document.querySelector('#message').textContent"), /конечным числом/));
  assert.match(await evaluate("document.querySelector('#event-list').textContent"), /command.expression/);
  assert.deepEqual(errors, []);
  console.log("Chrome: initial-state drag, manual disturbance, playback, replay, swing-up, stand, calibration, switches, comparison, CSV, import/export and formulas passed");
} finally {
  socket?.close();
  chrome?.kill();
  server.kill();
}
