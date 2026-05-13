import * as fs from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";

vi.mock("@earendil-works/pi-coding-agent", () => ({
  DynamicBorder: class DynamicBorder {},
}));

vi.mock("@earendil-works/pi-tui", () => ({
  Container: class Container {
    addChild(_child: unknown) {}

    render(_width: number): string[] {
      return [];
    }

    invalidate() {}
  },
  Key: {
    ctrlShift(key: string): string {
      return `ctrl+shift+${key}`;
    },
  },
  SelectList: class SelectList {
    onSelect?: (item: { value: string }) => void;
    onCancel?: () => void;

    handleInput(_data: string) {}
  },
  Text: class Text {
    setText(_text: string) {}
  },
  truncateToWidth(text: string): string {
    return text;
  },
}));

const { default: themeSwitcherExtension } = await import("../src/index.js");

interface MockCtx {
  hasUI: boolean;
  cwd: string;
  ui: {
    getAllThemes: ReturnType<typeof vi.fn<() => Array<{ name: string }>>>;
    setTheme: ReturnType<typeof vi.fn<(name: string) => { success: boolean }>>;
    setStatus: ReturnType<typeof vi.fn>;
    notify: ReturnType<typeof vi.fn>;
    setWidget: ReturnType<typeof vi.fn>;
    custom: ReturnType<typeof vi.fn<() => Promise<null>>>;
    theme: {
      name: string;
      fg: ReturnType<typeof vi.fn<(color: string, text: string) => string>>;
      bold: ReturnType<typeof vi.fn<(text: string) => string>>;
    };
  };
}

interface CommandDefinition {
  description?: string;
  getArgumentCompletions?: (
    prefix: string,
  ) => Array<{ value: string; label: string }> | null;
  handler: (args: string, ctx: MockCtx) => Promise<void>;
}

interface ShortcutDefinition {
  description?: string;
  handler: (ctx: MockCtx) => Promise<void>;
}

interface ThemeToolResult {
  content: Array<{ type: string; text: string }>;
  details: { theme: string };
  terminate: boolean;
}

interface ToolDefinition {
  name: string;
  execute: (
    toolCallId: string,
    params: { name: string },
    signal: AbortSignal,
    onUpdate: (update: unknown) => void,
    ctx: MockCtx,
  ) => Promise<ThemeToolResult>;
}

type EventHandler = (...args: unknown[]) => unknown;

interface MockPi {
  registerCommand: ReturnType<typeof vi.fn>;
  registerTool: ReturnType<typeof vi.fn>;
  registerShortcut: ReturnType<typeof vi.fn>;
  on: ReturnType<typeof vi.fn>;
  sendMessage: ReturnType<typeof vi.fn>;
  commands: Map<string, CommandDefinition>;
  tools: Map<string, ToolDefinition>;
  shortcuts: Map<string, ShortcutDefinition>;
  events: Map<string, EventHandler[]>;
}

function createMockPi(): MockPi {
  const commands = new Map<string, CommandDefinition>();
  const tools = new Map<string, ToolDefinition>();
  const shortcuts = new Map<string, ShortcutDefinition>();
  const events = new Map<string, EventHandler[]>();

  return {
    registerCommand: vi.fn((name: string, definition: CommandDefinition) => {
      commands.set(name, definition);
    }),
    registerTool: vi.fn((definition: ToolDefinition) => {
      tools.set(definition.name, definition);
    }),
    registerShortcut: vi.fn(
      (shortcut: string, definition: ShortcutDefinition) => {
        shortcuts.set(shortcut, definition);
      },
    ),
    on: vi.fn((event: string, handler: EventHandler) => {
      events.set(event, [...(events.get(event) ?? []), handler]);
    }),
    sendMessage: vi.fn(),
    commands,
    tools,
    shortcuts,
    events,
  };
}

function createMockCtx(options?: {
  hasUI?: boolean;
  themeNames?: string[];
  activeTheme?: string;
}): MockCtx {
  const themeNames = options?.themeNames ?? ["dark", "light", "tokyo-night"];
  const activeTheme = options?.activeTheme ?? themeNames[0] ?? "dark";

  return {
    hasUI: options?.hasUI ?? true,
    cwd: process.cwd(),
    ui: {
      getAllThemes: vi.fn(() => themeNames.map((name) => ({ name }))),
      setTheme: vi.fn((name: string) => ({
        success: themeNames.includes(name),
      })),
      setStatus: vi.fn(),
      notify: vi.fn(),
      setWidget: vi.fn(),
      custom: vi.fn(async () => null),
      theme: {
        name: activeTheme,
        fg: vi.fn((_color: string, text: string) => text),
        bold: vi.fn((text: string) => text),
      },
    },
  };
}

describe("pi-theme-switcher package", () => {
  it("declares the pi-package keyword and extension manifest", () => {
    const packageJson = JSON.parse(
      fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    ) as {
      keywords?: string[];
      pi?: { extensions?: string[] };
      peerDependencies?: Record<string, string>;
    };

    expect(packageJson.keywords).toContain("pi-package");
    expect(packageJson.pi?.extensions).toEqual(["./src/index.ts"]);
    expect(packageJson.peerDependencies).toMatchObject({
      "@earendil-works/pi-coding-agent": "*",
      "@earendil-works/pi-tui": "*",
      typebox: "*",
    });
  });

  it("registers theme, theme-status, switch_theme, and the cycling shortcut", () => {
    const pi = createMockPi();

    themeSwitcherExtension(pi as unknown as ExtensionAPI);

    expect(pi.commands.has("theme")).toBe(true);
    expect(pi.commands.has("theme-status")).toBe(true);
    expect(pi.tools.has("switch_theme")).toBe(true);
    expect(pi.registerShortcut).toHaveBeenCalledTimes(1);
  });

  it("switches directly to a named theme from /theme", async () => {
    const pi = createMockPi();
    themeSwitcherExtension(pi as unknown as ExtensionAPI);
    const ctx = createMockCtx({ activeTheme: "dark" });

    const themeCommand = pi.commands.get("theme");
    expect(themeCommand).toBeDefined();
    if (!themeCommand) throw new Error("theme command not registered");

    await themeCommand.handler("light", ctx);

    expect(ctx.ui.setTheme).toHaveBeenCalledWith("light");
    expect(ctx.ui.setStatus).toHaveBeenCalledWith(
      "theme-switcher",
      "theme:light",
    );
    expect(ctx.ui.notify).toHaveBeenCalledWith(
      '🎨 Theme switched to "light"',
      "info",
    );
  });

  it("reports invalid theme names from /theme", async () => {
    const pi = createMockPi();
    themeSwitcherExtension(pi as unknown as ExtensionAPI);
    const ctx = createMockCtx();

    const themeCommand = pi.commands.get("theme");
    expect(themeCommand).toBeDefined();
    if (!themeCommand) throw new Error("theme command not registered");

    await themeCommand.handler("missing-theme", ctx);

    expect(ctx.ui.setTheme).not.toHaveBeenCalled();
    expect(ctx.ui.notify).toHaveBeenCalledWith(
      'Unknown theme "missing-theme". Available: dark, light, tokyo-night',
      "error",
    );
  });

  it("emits package metadata from /theme-status", async () => {
    const pi = createMockPi();
    themeSwitcherExtension(pi as unknown as ExtensionAPI);
    const ctx = createMockCtx({ activeTheme: "tokyo-night" });

    const statusCommand = pi.commands.get("theme-status");
    expect(statusCommand).toBeDefined();
    if (!statusCommand) throw new Error("theme-status command not registered");

    await statusCommand.handler("", ctx);

    expect(pi.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        customType: "theme-switcher-status",
        display: true,
        content: expect.stringContaining(
          "@davehardy20/pi-theme-switcher v0.1.0",
        ),
        details: expect.objectContaining({
          packageName: "@davehardy20/pi-theme-switcher",
          version: "0.1.0",
          activeTheme: "tokyo-night",
          themes: ["dark", "light", "tokyo-night"],
        }),
      }),
    );
  });

  it("switch_theme changes theme without queueing a reload turn", async () => {
    const pi = createMockPi();
    themeSwitcherExtension(pi as unknown as ExtensionAPI);
    const ctx = createMockCtx({ activeTheme: "dark" });

    const tool = pi.tools.get("switch_theme");
    expect(tool).toBeDefined();
    if (!tool) throw new Error("switch_theme tool not registered");

    const result = await tool.execute(
      "tc1",
      { name: "tokyo-night" },
      new AbortController().signal,
      () => {},
      ctx,
    );

    expect(ctx.ui.setTheme).toHaveBeenCalledWith("tokyo-night");
    expect(result.terminate).toBe(true);
    expect(result.details).toEqual({ theme: "tokyo-night" });
    expect(result.content[0].text).toContain(
      'Theme switched to "tokyo-night".',
    );
  });
});
