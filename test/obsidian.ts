/**
 * Runtime stand-in for the Obsidian API, aliased to the `obsidian` module by
 * vitest.config.ts. It records what the plugin registers and builds real DOM
 * nodes so composition tests can drive the plugin the way Obsidian does.
 * Type checking still runs against the real `obsidian` package.
 */

export interface MockCommand {
  id: string;
  name: string;
  callback?: () => unknown;
}

export interface MockRibbonIcon {
  icon: string;
  title: string;
  callback: (event: MouseEvent) => unknown;
  el: HTMLElement;
}

export class Notice {
  static readonly messages: string[] = [];

  constructor(
    readonly message: string,
    readonly duration?: number,
  ) {
    Notice.messages.push(message);
  }
}

export class Modal {
  readonly containerEl = document.createElement("div");
  readonly titleEl = document.createElement("div");
  readonly contentEl = document.createElement("div");

  constructor(readonly app: unknown) {
    this.containerEl.append(this.titleEl, this.contentEl);
  }

  open(): void {
    document.body.appendChild(this.containerEl);
    void this.onOpen();
  }

  close(): void {
    this.onClose();
    this.containerEl.remove();
  }

  onOpen(): void | Promise<void> {}

  onClose(): void {}
}

export class TextComponent {
  readonly inputEl: HTMLInputElement;

  constructor(containerEl: HTMLElement) {
    this.inputEl = document.createElement("input");
    this.inputEl.type = "text";
    containerEl.appendChild(this.inputEl);
  }

  getValue(): string {
    return this.inputEl.value;
  }

  setValue(value: string): this {
    this.inputEl.value = value;
    return this;
  }

  setPlaceholder(placeholder: string): this {
    this.inputEl.placeholder = placeholder;
    return this;
  }

  onChange(callback: (value: string) => unknown): this {
    this.inputEl.addEventListener("input", () => callback(this.inputEl.value));
    return this;
  }
}

export class Setting {
  readonly settingEl: HTMLElement;
  readonly controlEl: HTMLElement;

  constructor(containerEl: HTMLElement) {
    this.settingEl = document.createElement("div");
    this.controlEl = document.createElement("div");
    this.settingEl.appendChild(this.controlEl);
    containerEl.appendChild(this.settingEl);
  }

  setName(name: string): this {
    this.settingEl.setAttribute("data-setting-name", name);
    return this;
  }

  setDesc(desc: string): this {
    this.settingEl.setAttribute("data-setting-desc", desc);
    return this;
  }

  addText(callback: (component: TextComponent) => unknown): this {
    callback(new TextComponent(this.controlEl));
    return this;
  }
}

export class PluginSettingTab {
  readonly containerEl = document.createElement("div");

  constructor(
    readonly app: unknown,
    readonly plugin: unknown,
  ) {}

  display(): void {}

  hide(): void {}
}

export class MarkdownView {}

export class Plugin {
  readonly commands: MockCommand[] = [];
  readonly ribbonIcons: MockRibbonIcon[] = [];
  readonly statusBarItems: HTMLElement[] = [];
  readonly settingTabs: PluginSettingTab[] = [];
  readonly savedData: unknown[] = [];
  storedData: unknown = undefined;

  constructor(
    readonly app: unknown,
    readonly manifest: unknown,
  ) {}

  addCommand(command: MockCommand): MockCommand {
    this.commands.push(command);
    return command;
  }

  addRibbonIcon(icon: string, title: string, callback: (event: MouseEvent) => unknown): HTMLElement {
    const el = document.createElement("div");
    el.setAttribute("aria-label", title);
    this.ribbonIcons.push({ icon, title, callback, el });
    return el;
  }

  addStatusBarItem(): HTMLElement {
    const el = document.createElement("div");
    this.statusBarItems.push(el);
    return el;
  }

  addSettingTab(settingTab: PluginSettingTab): void {
    this.settingTabs.push(settingTab);
  }

  async loadData(): Promise<unknown> {
    return this.storedData;
  }

  async saveData(data: unknown): Promise<void> {
    this.storedData = data;
    this.savedData.push(data);
  }
}

export interface RequestUrlParam {
  url: string;
  method?: string;
  contentType?: string;
  body?: string | ArrayBuffer;
  headers?: Record<string, string>;
  throw?: boolean;
}

export interface RequestUrlResponse {
  status: number;
  headers: Record<string, string>;
  arrayBuffer: ArrayBuffer;
  json: unknown;
  text: string;
}

export const requestUrlCalls: RequestUrlParam[] = [];

function emptyResponse(): RequestUrlResponse {
  return { status: 200, headers: {}, arrayBuffer: new ArrayBuffer(0), json: null, text: "" };
}

let nextResponse = emptyResponse();

export function setRequestUrlResponse(response: Partial<RequestUrlResponse>): void {
  nextResponse = { ...emptyResponse(), ...response };
}

export async function requestUrl(request: RequestUrlParam): Promise<RequestUrlResponse> {
  requestUrlCalls.push(request);
  return nextResponse;
}

export function resetObsidianMock(): void {
  Notice.messages.length = 0;
  requestUrlCalls.length = 0;
  setRequestUrlResponse({});
}
