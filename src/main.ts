import {
  App,
  ItemView,
  Modal,
  Notice,
  Plugin,
  PluginSettingTab,
  Setting,
  WorkspaceLeaf,
  normalizePath
} from "obsidian";

import * as http from "http";
import * as fs from "fs";
import * as path from "path";

import DiceBox from "@3d-dice/dice-box";
import RAPIER from "@dimforge/rapier3d-compat";

const VIEW_TYPE_DICE = "ttrpg-tools-dice-view";

type DiceTheme = string;
type DiceAudioSurface = "felt" | "wood" | "stone" | "metal";
type AudioContextConstructor = new () => AudioContext;

interface TtrpgDiceSettings {
  defaultNotation: string;
  theme: DiceTheme;
  themeColor: string;
  scale: number;
  throwForce: number;
  enableShadows: boolean;
  offscreen: boolean;
  showStatusBarResult: boolean;
  keepHistory: number;
  enableAudio: boolean;
  audioSurface: DiceAudioSurface;
  audioMasterVolume: number;
  audioImpactThreshold: number;
  audioStereoWidth: number;
  audioShake: boolean;
  audioRollingTail: boolean;
}

const DEFAULT_SETTINGS: TtrpgDiceSettings = {
  defaultNotation: "1d20",
  theme: "default",
  themeColor: "#2e8555",
  scale: 5,
  throwForce: 5,
  enableShadows: true,
  offscreen: true,
  showStatusBarResult: true,
  keepHistory: 15,
  enableAudio: true,
  audioSurface: "felt",
  audioMasterVolume: 0.7,
  audioImpactThreshold: 0.12,
  audioStereoWidth: 0.45,
  audioShake: true,
  audioRollingTail: true
};

interface RollResult {
  notation: string;
  total: number | null;
  details: string;
  source: "dice-box" | "fallback";
  timestamp: number;
  raw?: unknown;
}

interface DiceThemeConfig {
  meshFile?: string;
  extends?: string;
}

interface AudioRollPlan {
  notation: string;
  count: number;
  sides: number;
  modifier: number;
  totalDice: number;
  durationHintMs: number;
  throwForce: number;
  scale: number;
  surface: DiceAudioSurface;
}

interface DiceAudioSurfacePreset {
  resonances: number[];
  damping: number;
  brightness: number;
  rollBandHz: number;
  rollLowpassHz: number;
  rollQ: number;
  ring: number;
  hardness: number;
  friction: number;
  restitution: number;
}

interface DiceAudioDiePreset {
  radius: number;
  density: number;
  hardness: number;
  brightness: number;
  linearDamping: number;
  angularDamping: number;
  restitution: number;
  friction: number;
}

interface RapierAudioSession {
  plan: AudioRollPlan;
  surfacePreset: DiceAudioSurfacePreset;
  diePreset: DiceAudioDiePreset;
  startedAt: number;
  observedDurationMs: number | null;
  finishRequestedAt: number | null;
  disposed: boolean;

  world: any;
  eventQueue: any;
  trayColliders: any[];
  diceBodies: any[];
  diceColliders: any[];

  timer: number | null;
  lastTickAt: number;
  accumulatorMs: number;

  activeContactPairs: Set<string>;
  pairLastImpactAt: Map<string, number>;

  rollingSource: AudioBufferSourceNode | null;
  rollingGain: GainNode | null;
  rollingBandpass: BiquadFilterNode | null;
  rollingLowpass: BiquadFilterNode | null;
  rollingPanner: StereoPannerNode | null;

  lowNoiseSource: AudioBufferSourceNode | null;
  lowNoiseGain: GainNode | null;
  lowNoiseHighpass: BiquadFilterNode | null;
  lowNoiseBandpass: BiquadFilterNode | null;
  lowNoiseLowpass: BiquadFilterNode | null;
  lowNoisePanner: StereoPannerNode | null;
}

const DICE_AUDIO_SURFACE_PRESETS: Record<
  DiceAudioSurface,
  DiceAudioSurfacePreset
> = {
  felt: {
    resonances: [380, 920, 1700],
    damping: 0.88,
    brightness: 0.34,
    rollBandHz: 260,
    rollLowpassHz: 1500,
    rollQ: 0.85,
    ring: 0.08,
    hardness: 0.24,
    friction: 1.15,
    restitution: 0.03
  },
  wood: {
    resonances: [520, 1280, 2450],
    damping: 0.83,
    brightness: 0.62,
    rollBandHz: 430,
    rollLowpassHz: 2900,
    rollQ: 1.15,
    ring: 0.18,
    hardness: 0.56,
    friction: 0.72,
    restitution: 0.09
  },
  stone: {
    resonances: [610, 1580, 3050],
    damping: 0.79,
    brightness: 0.8,
    rollBandHz: 520,
    rollLowpassHz: 3800,
    rollQ: 1.3,
    ring: 0.28,
    hardness: 0.74,
    friction: 0.52,
    restitution: 0.15
  },
  metal: {
    resonances: [790, 2100, 4300],
    damping: 0.73,
    brightness: 0.98,
    rollBandHz: 720,
    rollLowpassHz: 7000,
    rollQ: 1.65,
    ring: 0.46,
    hardness: 0.95,
    friction: 0.36,
    restitution: 0.24
  }
};

const DICE_AUDIO_DIE_PRESETS: Record<number, DiceAudioDiePreset> = {
  4: {
    radius: 0.18,
    density: 1.1,
    hardness: 0.66,
    brightness: 0.62,
    linearDamping: 0.18,
    angularDamping: 0.1,
    restitution: 0.16,
    friction: 0.62
  },
  6: {
    radius: 0.19,
    density: 1.22,
    hardness: 0.52,
    brightness: 0.48,
    linearDamping: 0.2,
    angularDamping: 0.12,
    restitution: 0.12,
    friction: 0.76
  },
  8: {
    radius: 0.185,
    density: 1.16,
    hardness: 0.6,
    brightness: 0.58,
    linearDamping: 0.18,
    angularDamping: 0.1,
    restitution: 0.15,
    friction: 0.66
  },
  10: {
    radius: 0.19,
    density: 1.14,
    hardness: 0.64,
    brightness: 0.66,
    linearDamping: 0.16,
    angularDamping: 0.09,
    restitution: 0.18,
    friction: 0.58
  },
  12: {
    radius: 0.2,
    density: 1.18,
    hardness: 0.67,
    brightness: 0.68,
    linearDamping: 0.16,
    angularDamping: 0.09,
    restitution: 0.18,
    friction: 0.54
  },
  20: {
    radius: 0.21,
    density: 1.14,
    hardness: 0.72,
    brightness: 0.75,
    linearDamping: 0.15,
    angularDamping: 0.08,
    restitution: 0.19,
    friction: 0.48
  },
  100: {
    radius: 0.19,
    density: 1.14,
    hardness: 0.64,
    brightness: 0.66,
    linearDamping: 0.16,
    angularDamping: 0.09,
    restitution: 0.18,
    friction: 0.58
  }
};

export default class TtrpgToolsDicePlugin extends Plugin {
  settings: TtrpgDiceSettings = DEFAULT_SETTINGS;
  statusBarEl: HTMLElement | null = null;
  assetServer: LocalDiceAssetServer | null = null;
  globalDiceOverlay: GlobalDiceOverlay | null = null;
  audioEngine: DiceAudioEngine | null = null;
  lastResult: RollResult | null = null;
  availableThemes: DiceTheme[] = ["default"];

  async onload() {
    await this.loadSettings();
    await this.startDiceAssetServer();
    await this.refreshAvailableThemes();

    this.audioEngine = new DiceAudioEngine(this);
    this.globalDiceOverlay = new GlobalDiceOverlay(this);

    this.registerView(
      VIEW_TYPE_DICE,
      (leaf) => new DicePaneView(leaf, this)
    );

    this.statusBarEl = this.addStatusBarItem();
    this.updateStatusBar();

    this.addRibbonIcon("dices", "TTRPG Dice Roller öffnen", async () => {
      await this.activateDiceView();
    });

    this.addCommand({
      id: "open-dice-pane",
      name: "Open dice pane",
      callback: async () => {
        await this.activateDiceView();
      }
    });

    this.addCommand({
      id: "quick-roll-default",
      name: "Quick roll default dice",
      callback: async () => {
        const view = await this.activateDiceView();
        await view.roll(this.settings.defaultNotation);
      }
    });

    this.addCommand({
      id: "open-quick-dice-settings",
      name: "Open quick dice settings",
      callback: () => {
        new DiceSettingsModal(this.app, this).open();
      }
    });

    this.addSettingTab(new DicePluginSettingTab(this.app, this));
  }

  async onunload() {
    this.app.workspace.detachLeavesOfType(VIEW_TYPE_DICE);

    if (this.audioEngine) {
      this.audioEngine.dispose();
      this.audioEngine = null;
    }

    if (this.globalDiceOverlay) {
      this.globalDiceOverlay.dispose();
      this.globalDiceOverlay = null;
    }

    if (this.assetServer) {
      await this.assetServer.stop();
      this.assetServer = null;
    }
  }

  async activateDiceView(): Promise<DicePaneView> {
    let leaf = this.app.workspace.getLeavesOfType(VIEW_TYPE_DICE)[0];

    if (!leaf) {
      const rightLeaf = this.app.workspace.getRightLeaf(false);

      if (!rightLeaf) {
        throw new Error("Could not create right sidebar leaf for TTRPG dice view.");
      }

      leaf = rightLeaf;

      await leaf.setViewState({
        type: VIEW_TYPE_DICE,
        active: true
      });
    }

    this.app.workspace.revealLeaf(leaf);

    const view = leaf.view;

    if (view instanceof DicePaneView) {
      return view;
    }

    throw new Error("Could not open TTRPG dice view.");
  }

  async loadSettings() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
    this.settings.theme = String(this.settings.theme || "default");
    this.settings.audioSurface = (
      ["felt", "wood", "stone", "metal"].includes(this.settings.audioSurface)
        ? this.settings.audioSurface
        : "felt"
    ) as DiceAudioSurface;
    this.settings.audioMasterVolume = clamp(
      Number(this.settings.audioMasterVolume ?? DEFAULT_SETTINGS.audioMasterVolume),
      0,
      1
    );
    this.settings.audioImpactThreshold = clamp(
      Number(this.settings.audioImpactThreshold ?? DEFAULT_SETTINGS.audioImpactThreshold),
      0.01,
      0.75
    );
    this.settings.audioStereoWidth = clamp(
      Number(this.settings.audioStereoWidth ?? DEFAULT_SETTINGS.audioStereoWidth),
      0,
      1
    );
    this.settings.enableAudio = coerceBoolean(
      this.settings.enableAudio,
      DEFAULT_SETTINGS.enableAudio
    );
    this.settings.audioShake = coerceBoolean(
      this.settings.audioShake,
      DEFAULT_SETTINGS.audioShake
    );
    this.settings.audioRollingTail = coerceBoolean(
      this.settings.audioRollingTail,
      DEFAULT_SETTINGS.audioRollingTail
    );
    this.settings.defaultNotation =
      normalizeNotation(this.settings.defaultNotation) || DEFAULT_SETTINGS.defaultNotation;
  }

  async saveSettings() {
    if (!this.availableThemes.includes(this.settings.theme)) {
      this.settings.theme = this.availableThemes.includes("default")
        ? "default"
        : this.availableThemes[0] ?? "default";
    }

    this.settings.defaultNotation =
      normalizeNotation(this.settings.defaultNotation) || DEFAULT_SETTINGS.defaultNotation;

    await this.saveData(this.settings);

    if (this.globalDiceOverlay) {
      await this.globalDiceOverlay.applySettings();
    }

    if (this.audioEngine) {
      await this.audioEngine.applySettings();
    }

    this.refreshDiceViews();
    this.updateStatusBar();
  }

  async refreshAvailableThemes() {
    try {
      const themes = this.getAvailableThemesFromDisk();

      this.availableThemes = themes.length > 0
        ? themes
        : ["default"];

      if (!this.availableThemes.includes(this.settings.theme)) {
        this.settings.theme = this.availableThemes.includes("default")
          ? "default"
          : this.availableThemes[0];
      }
    } catch (error) {
      console.error("[TTRPG Tools Dice] Could not refresh themes:", error);
      this.availableThemes = ["default"];
      this.settings.theme = "default";
    }
  }

  getAvailableThemesFromDisk(): DiceTheme[] {
    const themesRoot = path.join(this.getDiceAssetDiskPath(), "themes");

    if (!fs.existsSync(themesRoot)) {
      return ["default"];
    }

    const entries = fs.readdirSync(themesRoot, { withFileTypes: true });

    const themes = entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .filter((dirName) => {
        const configPath = path.join(themesRoot, dirName, "theme.config.json");
        return fs.existsSync(configPath);
      })
      .sort((a, b) => {
        if (a === "default") return -1;
        if (b === "default") return 1;
        return a.localeCompare(b);
      });

    return themes;
  }

  refreshDiceViews() {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_DICE)) {
      const view = leaf.view;

      if (view instanceof DicePaneView) {
        view.applySettings();
      }
    }
  }

  async roll3d(notation: string): Promise<RollResult> {
    if (!this.globalDiceOverlay) {
      const result = rollFallback(notation);
      this.setLastResult(result);
      return result;
    }

    const result = await this.globalDiceOverlay.roll(notation);
    this.setLastResult(result);
    return result;
  }

  setLastResult(result: RollResult | null) {
    this.lastResult = result;
    this.updateStatusBar();
  }

  async startDiceAssetServer() {
    let assetRoot: string;

    try {
      assetRoot = this.getDiceAssetDiskPath();
    } catch (error) {
      console.error("[TTRPG Tools Dice] Could not resolve asset disk path:", error);

      new Notice(
        "TTRPG Dice: Asset-Pfad konnte nicht ermittelt werden. Desktop Obsidian benötigt."
      );

      return;
    }

    if (!fs.existsSync(assetRoot)) {
      console.error("[TTRPG Tools Dice] Asset folder does not exist:", assetRoot);

      new Notice(
        "TTRPG Dice: Asset-Ordner fehlt. Erwartet wird ./assets mit ammo/ und themes/."
      );

      return;
    }

    const defaultThemeConfig = path.join(
      assetRoot,
      "themes",
      "default",
      "theme.config.json"
    );

    const ammoWasm = path.join(assetRoot, "ammo", "ammo.wasm.wasm");

    if (!fs.existsSync(defaultThemeConfig)) {
      console.error("[TTRPG Tools Dice] Default theme config missing:", defaultThemeConfig);

      new Notice(
        "TTRPG Dice: assets/themes/default/theme.config.json fehlt."
      );

      return;
    }

    if (!fs.existsSync(ammoWasm)) {
      console.error("[TTRPG Tools Dice] Ammo WASM missing:", ammoWasm);

      new Notice(
        "TTRPG Dice: assets/ammo/ammo.wasm.wasm fehlt."
      );

      return;
    }

    this.assetServer = new LocalDiceAssetServer(assetRoot);
    await this.assetServer.start();

    console.log("[TTRPG Tools Dice] Asset server:", this.assetServer.url);
  }

  getDiceAssetDiskPath(): string {
    const adapter = this.app.vault.adapter as unknown as {
      getBasePath?: () => string;
    };

    if (typeof adapter.getBasePath !== "function") {
      throw new Error(
        "This plugin requires desktop Obsidian because DiceBox assets are served from disk."
      );
    }

    const vaultBasePath = adapter.getBasePath();
    const manifestDir =
      this.manifest.dir ?? `.obsidian/plugins/${this.manifest.id}`;

    return path.join(
      vaultBasePath,
      ...manifestDir.split("/"),
      "assets"
    );
  }

  getDiceAssetPath(): string {
    if (this.assetServer?.url) {
      return this.assetServer.url;
    }

    const manifestDir =
      this.manifest.dir ?? `.obsidian/plugins/${this.manifest.id}`;

    const assetVaultPath = normalizePath(`${manifestDir}/assets/`);
    const resourcePath = this.app.vault.adapter.getResourcePath(assetVaultPath);

    return resourcePath.endsWith("/") ? resourcePath : `${resourcePath}/`;
  }

  updateStatusBar() {
    if (!this.statusBarEl) return;

    if (!this.settings.showStatusBarResult) {
      this.statusBarEl.empty();
      return;
    }

    if (this.lastResult) {
      this.statusBarEl.setText(
        `🎲 ${this.lastResult.notation}: ${this.lastResult.total ?? "?"}`
      );
      return;
    }

    this.statusBarEl.setText("🎲 TTRPG Dice ready");
  }
}

class DicePaneView extends ItemView {
  plugin: TtrpgToolsDicePlugin;

  rootEl!: HTMLElement;
  resultBarEl!: HTMLElement;
  inputEl!: HTMLInputElement;
  rollButtonEl!: HTMLButtonElement;
  historyEl!: HTMLElement;
  statusEl!: HTMLElement;

  history: RollResult[] = [];

  constructor(leaf: WorkspaceLeaf, plugin: TtrpgToolsDicePlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType(): string {
    return VIEW_TYPE_DICE;
  }

  getDisplayText(): string {
    return "TTRPG Dice";
  }

  getIcon(): string {
    return "dices";
  }

  async onOpen() {
    this.render();

    this.statusEl.setText(
      "Bereit. Würfel werden über der Obsidian-Oberfläche angezeigt."
    );
  }

  async onClose() {
    // Nothing to clean up here.
  }

  render() {
    const container = this.contentEl;
    container.empty();
    container.addClass("ttrpg-dice-view");

    this.rootEl = container.createDiv({
      cls: "ttrpg-dice-root"
    });

    const headerEl = this.rootEl.createDiv({
      cls: "ttrpg-dice-header"
    });

    headerEl.createDiv({
      cls: "ttrpg-dice-title",
      text: "TTRPG Tools: Dice"
    });

    const headerActionsEl = headerEl.createDiv({
      cls: "ttrpg-dice-header-actions"
    });

    const settingsButton = headerActionsEl.createEl("button", {
      cls: "ttrpg-dice-icon-button",
      text: "⚙"
    });

    settingsButton.ariaLabel = "Dice settings";
    settingsButton.addEventListener("click", () => {
      new DiceSettingsModal(this.app, this.plugin).open();
    });

    this.resultBarEl = this.rootEl.createDiv({
      cls: "ttrpg-dice-result-bar",
      text: "Bereit."
    });

    const controlsEl = this.rootEl.createDiv({
      cls: "ttrpg-dice-controls"
    });

    const inputRowEl = controlsEl.createDiv({
      cls: "ttrpg-dice-input-row"
    });

    this.inputEl = inputRowEl.createEl("input", {
      cls: "ttrpg-dice-input",
      type: "text",
      value: this.plugin.settings.defaultNotation
    });

    this.inputEl.placeholder = "z. B. 1d20, 2d6+3";

    this.inputEl.addEventListener("keydown", async (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        await this.rollFromInput();
      }
    });

    this.rollButtonEl = inputRowEl.createEl("button", {
      cls: "ttrpg-dice-roll-button",
      text: "Würfeln"
    });

    this.rollButtonEl.addEventListener("click", async () => {
      await this.rollFromInput();
    });

    const quickEl = controlsEl.createDiv({
      cls: "ttrpg-dice-quick-buttons"
    });

    const quickRolls = [
      "1d4",
      "1d6",
      "1d8",
      "1d10",
      "1d12",
      "1d20",
      "1d100",
      "2d20"
    ];

    for (const notation of quickRolls) {
      const button = quickEl.createEl("button", {
        text: notation
      });

      button.addEventListener("click", async () => {
        this.inputEl.value = notation;
        await this.roll(notation);
      });
    }

    this.statusEl = this.rootEl.createDiv({
      cls: "ttrpg-dice-status"
    });

    this.historyEl = this.rootEl.createDiv({
      cls: "ttrpg-dice-history"
    });

    this.renderHistory();
  }

  applySettings() {
    if (this.inputEl && !this.inputEl.value) {
      this.inputEl.value = this.plugin.settings.defaultNotation;
    }

    const maxHistory = Math.max(1, this.plugin.settings.keepHistory);
    this.history = this.history.slice(0, maxHistory);
    this.renderHistory();

    if (this.statusEl) {
      this.statusEl.setText("Settings gespeichert.");
    }
  }

  async rollFromInput() {
    await this.roll(this.inputEl.value);
  }

  async roll(notation: string) {
    notation = normalizeNotation(notation);

    if (!notation) {
      new Notice("Bitte eine Würfelnotation eingeben, z. B. 1d20.");
      return;
    }

    if (!isSupportedSimpleNotation(notation)) {
      new Notice(
        "Aktuell unterstützt: Nd4, Nd6, Nd8, Nd10, Nd12, Nd20, Nd100 mit optionalem +X/-X. Auch d% und d00 werden als d100 erkannt."
      );
      return;
    }

    this.inputEl.value = notation;
    this.resultBarEl.setText(`Würfle ${notation} …`);
    this.resultBarEl.title = "";
    this.rollButtonEl.disabled = true;
    this.statusEl.setText("Würfle über der Obsidian-Oberfläche …");

    try {
      const result = await this.plugin.roll3d(notation);

      this.addResult(result);
      this.renderResult(result);

      this.statusEl.setText(result.details);
    } catch (error) {
      console.error("[TTRPG Tools Dice] Roll failed:", error);

      const fallbackResult = rollFallback(notation);

      this.plugin.setLastResult(fallbackResult);
      this.addResult(fallbackResult);
      this.renderResult(fallbackResult);

      this.statusEl.setText(fallbackResult.details);
      new Notice("3D-Wurf fehlgeschlagen. Fallback-Ergebnis verwendet.");
    } finally {
      this.rollButtonEl.disabled = false;
    }
  }

  addResult(result: RollResult) {
    this.history.unshift(result);

    const maxHistory = Math.max(1, this.plugin.settings.keepHistory);
    this.history = this.history.slice(0, maxHistory);
  }

  renderResult(result: RollResult) {
    const totalText = result.total === null ? "?" : String(result.total);
    const sourceText = result.source === "dice-box" ? "3D" : "Fallback";

    this.resultBarEl.empty();
    this.resultBarEl.title = result.details;

    this.resultBarEl.createSpan({
      cls: "ttrpg-dice-result-notation",
      text: result.notation
    });

    this.resultBarEl.createSpan({
      cls: "ttrpg-dice-result-total",
      text: totalText
    });

    this.resultBarEl.createSpan({
      cls: "ttrpg-dice-result-meta",
      text: sourceText
    });

    this.renderHistory();
  }

  renderHistory() {
    if (!this.historyEl) return;

    this.historyEl.empty();

    this.historyEl.createDiv({
      cls: "ttrpg-dice-history-title",
      text: "Historie"
    });

    if (this.history.length === 0) {
      this.historyEl.createDiv({
        cls: "ttrpg-dice-history-empty",
        text: "Noch keine Würfe."
      });
      return;
    }

    for (const result of this.history) {
      const row = this.historyEl.createDiv({
        cls: "ttrpg-dice-history-row"
      });

      row.title = result.details;

      row.createSpan({
        cls: "ttrpg-dice-history-notation",
        text: result.notation
      });

      row.createSpan({
        cls: "ttrpg-dice-history-total",
        text: result.total === null ? "?" : String(result.total)
      });

      row.createSpan({
        cls: "ttrpg-dice-history-time",
        text: formatTime(result.timestamp)
      });
    }
  }
}

class GlobalDiceOverlay {
  plugin: TtrpgToolsDicePlugin;

  hostEl: HTMLDivElement;
  diceBox: any | null = null;

  diceBoxReady = false;
  diceBoxInitPromise: Promise<void> | null = null;
  activeTheme: DiceTheme = "default";

  resizeObserver: ResizeObserver | null = null;
  hideTimer: number | null = null;
  resizeSyncRaf: number | null = null;
  resizeSyncTimeout: number | null = null;
  lastInitAttempt = 0;
  lastFailureNoticeAt = 0;

  constructor(plugin: TtrpgToolsDicePlugin) {
    this.plugin = plugin;

    this.hostEl = document.createElement("div");
    this.hostEl.id = `ttrpg-tools-dice-global-overlay-${Date.now()}`;
    this.hostEl.className = "ttrpg-tools-dice-global-overlay";

    this.applyBaseStyles();
    document.body.appendChild(this.hostEl);

    this.updateBounds();

    window.addEventListener("resize", this.handleWindowResize);

    const appEl = this.getAppSurfaceElement();

    if (appEl && typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => {
        this.updateBounds();
      });

      this.resizeObserver.observe(appEl);
    }
  }

  handleWindowResize = () => {
    this.updateBounds();
  };

  dispose() {
    window.removeEventListener("resize", this.handleWindowResize);

    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }

    if (this.hideTimer !== null) {
      window.clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }

    if (this.resizeSyncRaf !== null) {
      window.cancelAnimationFrame(this.resizeSyncRaf);
      this.resizeSyncRaf = null;
    }

    if (this.resizeSyncTimeout !== null) {
      window.clearTimeout(this.resizeSyncTimeout);
      this.resizeSyncTimeout = null;
    }

    try {
      if (this.diceBox && typeof this.diceBox.clear === "function") {
        this.diceBox.clear();
      }
    } catch {
      // Ignore cleanup errors.
    }

    this.diceBox = null;
    this.diceBoxReady = false;
    this.diceBoxInitPromise = null;

    this.hostEl.remove();
  }

  applyBaseStyles() {
    const style = this.hostEl.style;

    style.position = "fixed";
    style.zIndex = "9999";
    style.pointerEvents = "none";
    style.overflow = "hidden";
    style.background = "transparent";
    style.opacity = "0";
    style.transition = "opacity 160ms ease";
    style.contain = "layout style";
  }

  getAppSurfaceElement(): HTMLElement | null {
    return (
      document.querySelector(".app-container") as HTMLElement | null
    ) ?? document.body;
  }

  getOverlayRect(): {
    left: number;
    top: number;
    width: number;
    height: number;
  } {
    const appEl = this.getAppSurfaceElement();

    const appRect = appEl
      ? appEl.getBoundingClientRect()
      : new DOMRect(0, 0, window.innerWidth, window.innerHeight);

    const titlebarEl =
      document.querySelector(".titlebar") as HTMLElement | null;

    const ribbonEl =
      document.querySelector(".workspace-ribbon.mod-left") as HTMLElement | null;

    const titlebarRect = titlebarEl?.getBoundingClientRect();
    const ribbonRect = ribbonEl?.getBoundingClientRect();

    const top = Math.max(
      appRect.top,
      titlebarRect ? titlebarRect.bottom : appRect.top
    );

    const left = Math.max(
      appRect.left,
      ribbonRect ? ribbonRect.right : appRect.left
    );

    return {
      left: Math.round(left),
      top: Math.round(top),
      width: Math.max(1, Math.round(appRect.right - left)),
      height: Math.max(1, Math.round(appRect.bottom - top))
    };
  }

  updateBounds() {
    const rect = this.getOverlayRect();

    this.hostEl.style.left = `${rect.left}px`;
    this.hostEl.style.top = `${rect.top}px`;
    this.hostEl.style.width = `${rect.width}px`;
    this.hostEl.style.height = `${rect.height}px`;

    this.normalizeCanvasPositionOnly();

    if (this.diceBoxReady) {
      this.requestDiceBoxResize();
    }
  }

  getCanvasEl(): HTMLCanvasElement | null {
    return this.hostEl.querySelector("canvas");
  }

  prepareCanvasForInit() {
    const canvas = this.getCanvasEl();

    if (!canvas) {
      return;
    }

    const rect = this.getOverlayRect();

    canvas.style.position = "absolute";
    canvas.style.left = "0";
    canvas.style.top = "0";
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    canvas.style.display = "block";
    canvas.style.pointerEvents = "none";
    canvas.style.imageRendering = "auto";

    if (
      canvas.width <= 0 ||
      canvas.height <= 0 ||
      (canvas.width === 300 && canvas.height === 150)
    ) {
      canvas.width = Math.max(1, rect.width);
      canvas.height = Math.max(1, rect.height);
    }
  }

  normalizeCanvasPositionOnly() {
    const canvas = this.getCanvasEl();

    if (!canvas) {
      return;
    }

    canvas.style.position = "absolute";
    canvas.style.left = "0";
    canvas.style.top = "0";
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    canvas.style.display = "block";
    canvas.style.pointerEvents = "none";
    canvas.style.imageRendering = "auto";
  }

  requestDiceBoxResize() {
    if (!this.diceBoxReady) {
      return;
    }

    if (this.resizeSyncRaf !== null) {
      window.cancelAnimationFrame(this.resizeSyncRaf);
    }

    if (this.resizeSyncTimeout !== null) {
      window.clearTimeout(this.resizeSyncTimeout);
      this.resizeSyncTimeout = null;
    }

    this.resizeSyncRaf = window.requestAnimationFrame(() => {
      this.resizeSyncRaf = null;

      this.normalizeCanvasPositionOnly();
      window.dispatchEvent(new Event("resize"));

      this.resizeSyncTimeout = window.setTimeout(() => {
        this.normalizeCanvasPositionOnly();
        window.dispatchEvent(new Event("resize"));
        this.resizeSyncTimeout = null;
      }, 48);
    });
  }

  async stabilizeCanvasAfterInit() {
    this.prepareCanvasForInit();
    await nextAnimationFrame();
    await nextAnimationFrame();
    this.requestDiceBoxResize();
    await waitMs(80);
    this.requestDiceBoxResize();
    await nextAnimationFrame();
    await nextAnimationFrame();
  }

  show() {
    this.updateBounds();

    if (this.hideTimer !== null) {
      window.clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }

    this.hostEl.style.opacity = "1";
    this.normalizeCanvasPositionOnly();

    if (this.diceBoxReady) {
      this.requestDiceBoxResize();
    }
  }

  hide() {
    this.hostEl.style.opacity = "0";
  }

  scheduleHide() {
    if (this.hideTimer !== null) {
      window.clearTimeout(this.hideTimer);
    }

    this.hideTimer = window.setTimeout(() => {
      this.hide();
      this.hideTimer = null;
    }, 5000);
  }

  async roll(notation: string): Promise<RollResult> {
    this.show();

    const audioStart = performance.now();
    void this.plugin.audioEngine?.beginRoll(notation);

    const ready = await this.ensureDiceBoxReady();

    if (!ready || !this.diceBox) {
      this.scheduleHide();
      const fallback = rollFallback(notation);
      this.plugin.audioEngine?.finishRoll(
        fallback,
        performance.now() - audioStart
      );
      return fallback;
    }

    this.normalizeCanvasPositionOnly();
    this.requestDiceBoxResize();

    await nextAnimationFrame();
    await nextAnimationFrame();

    try {
      const raw = await this.diceBox.roll(notation, {
        theme: this.plugin.settings.theme,
        themeColor: this.plugin.settings.themeColor,
        newStartPoint: true
      });

      this.normalizeCanvasPositionOnly();
      this.scheduleHide();

      const result = buildDiceBoxRollResult(raw, notation);
      this.plugin.audioEngine?.finishRoll(
        result,
        performance.now() - audioStart
      );
      return result;
    } catch (error) {
      console.error("[TTRPG Tools Dice] DiceBox roll failed:", error);
      this.noticeFailure("TTRPG Dice: 3D-Wurf fehlgeschlagen. Fallback aktiv.");
      this.scheduleHide();

      const fallback = rollFallback(notation);
      this.plugin.audioEngine?.finishRoll(
        fallback,
        performance.now() - audioStart
      );
      return fallback;
    }
  }

  async ensureDiceBoxReady(): Promise<boolean> {
    if (this.diceBoxReady && this.diceBox) {
      return true;
    }

    if (this.diceBoxInitPromise) {
      await this.diceBoxInitPromise;
      return this.diceBoxReady;
    }

    if (Date.now() - this.lastInitAttempt < 2000) {
      return this.diceBoxReady;
    }

    await this.initDiceBox();
    return this.diceBoxReady;
  }

  async initDiceBox() {
    if (this.diceBoxInitPromise) {
      return this.diceBoxInitPromise;
    }

    this.diceBoxInitPromise = this.initDiceBoxInner().finally(() => {
      this.diceBoxInitPromise = null;
    });

    return this.diceBoxInitPromise;
  }

  async initDiceBoxInner() {
    this.lastInitAttempt = Date.now();
    this.diceBoxReady = false;

    this.show();
    this.updateBounds();

    await nextAnimationFrame();
    await nextAnimationFrame();

    const selector = `#${this.hostEl.id}`;
    const canvasId = `${this.hostEl.id}-canvas`;
    const assetPath = this.plugin.getDiceAssetPath();

    const configuredTheme = getSafeDiceTheme(this.plugin.settings.theme);
    let themeToUse = configuredTheme;

    let themeConfig = await fetchJson<DiceThemeConfig>(
      `${assetPath}themes/${themeToUse}/theme.config.json`
    );

    if (!themeConfig && themeToUse !== "default") {
      themeToUse = "default";
      themeConfig = await fetchJson<DiceThemeConfig>(
        `${assetPath}themes/default/theme.config.json`
      );

      this.noticeFailure(
        `TTRPG Dice: Theme "${configuredTheme}" nicht gefunden. Default wird verwendet.`
      );
    }

    if (!themeConfig) {
      this.noticeFailure(
        "TTRPG Dice: theme.config.json konnte nicht geladen werden. Fallback aktiv."
      );
      return;
    }

    const meshUrl = getThemeMeshUrl(assetPath, themeToUse, themeConfig);
    const ammoUrl = `${assetPath}ammo/ammo.wasm.wasm`;

    const themeConfigOk = await canFetch(
      `${assetPath}themes/${themeToUse}/theme.config.json`
    );
    const meshOk = await canFetch(meshUrl);
    const ammoOk = await canFetch(ammoUrl);

    if (!themeConfigOk || !meshOk || !ammoOk) {
      console.error("[TTRPG Tools Dice] Asset check failed:", {
        themeConfig: `${assetPath}themes/${themeToUse}/theme.config.json`,
        meshUrl,
        ammoUrl
      });

      this.noticeFailure(
        "TTRPG Dice: Assets konnten nicht vollständig geladen werden. Bitte assets/themes und assets/ammo prüfen."
      );

      return;
    }

    try {
      this.hostEl.replaceChildren();

      if (this.diceBox && typeof this.diceBox.clear === "function") {
        try {
          this.diceBox.clear();
        } catch {
          // Ignore.
        }
      }

      this.diceBox = new DiceBox({
        container: selector,
        id: canvasId,
        assetPath,
        origin: "",
        theme: themeToUse,
        themeColor: this.plugin.settings.themeColor,
        scale: this.plugin.settings.scale,
        throwForce: this.plugin.settings.throwForce,
        enableShadows: this.plugin.settings.enableShadows,
        offscreen: this.plugin.settings.offscreen,
        onRollComplete: (results: unknown) => {
          console.debug("[TTRPG Tools Dice] onRollComplete", results);
        },
        onThemeConfigLoaded: (config: unknown) => {
          console.debug("[TTRPG Tools Dice] onThemeConfigLoaded", config);
        },
        onThemeLoaded: (theme: unknown) => {
          console.debug("[TTRPG Tools Dice] onThemeLoaded", theme);
        }
      });

      this.prepareCanvasForInit();
      await nextAnimationFrame();

      await withTimeout(
        this.diceBox.init(),
        12000,
        "DiceBox init timed out."
      );

      this.activeTheme = themeToUse;
      this.diceBoxReady = true;

      await this.stabilizeCanvasAfterInit();

      console.log("[TTRPG Tools Dice] DiceBox initialized with theme:", themeToUse);
    } catch (error) {
      console.error("[TTRPG Tools Dice] DiceBox init failed:", error);

      this.diceBox = null;
      this.diceBoxReady = false;

      this.noticeFailure(
        "TTRPG Dice: DiceBox konnte nicht initialisiert werden. Fallback aktiv."
      );
    }
  }

  async applySettings() {
    if (!this.diceBox || !this.diceBoxReady) {
      return;
    }

    try {
      await this.diceBox.updateConfig({
        theme: this.plugin.settings.theme,
        themeColor: this.plugin.settings.themeColor,
        scale: this.plugin.settings.scale,
        throwForce: this.plugin.settings.throwForce,
        enableShadows: this.plugin.settings.enableShadows,
        offscreen: this.plugin.settings.offscreen
      });

      await this.stabilizeCanvasAfterInit();
    } catch (error) {
      console.error("[TTRPG Tools Dice] Applying DiceBox settings failed:", error);
    }
  }

  noticeFailure(message: string) {
    const now = Date.now();

    if (now - this.lastFailureNoticeAt > 5000) {
      new Notice(message);
      this.lastFailureNoticeAt = now;
    }
  }
}

class DiceAudioEngine {
  plugin: TtrpgToolsDicePlugin;

  rapier: any | null = null;
  rapierInitPromise: Promise<boolean> | null = null;

  context: AudioContext | null = null;
  masterGain: GainNode | null = null;
  compressor: DynamicsCompressorNode | null = null;
  noiseBuffer: AudioBuffer | null = null;

  activeSession: RapierAudioSession | null = null;
  disposed = false;
  initFailedNoticeAt = 0;

  constructor(plugin: TtrpgToolsDicePlugin) {
    this.plugin = plugin;
  }

  async applySettings() {
    if (!this.context || !this.masterGain) {
      return;
    }

    this.masterGain.gain.setTargetAtTime(
      this.plugin.settings.enableAudio
        ? Math.max(0.0001, this.plugin.settings.audioMasterVolume)
        : 0.0001,
      this.context.currentTime,
      0.03
    );

    if (!this.plugin.settings.enableAudio) {
      this.stopActiveSession(true);
    }
  }

  dispose() {
    this.disposed = true;
    this.stopActiveSession(true);

    if (this.context && this.context.state !== "closed") {
      void this.context.close().catch(() => {
        // Ignore close errors.
      });
    }

    this.context = null;
    this.masterGain = null;
    this.compressor = null;
    this.noiseBuffer = null;
    this.rapier = null;
    this.rapierInitPromise = null;
  }

  async beginRoll(notation: string) {
    if (!this.plugin.settings.enableAudio) {
      return;
    }

    notation = normalizeNotation(notation);

    if (!notation || !isSupportedSimpleNotation(notation)) {
      return;
    }

    const ready = await this.ensureReady();

    if (!ready || !this.context || !this.masterGain || !this.noiseBuffer || !this.rapier) {
      return;
    }

    this.stopActiveSession(true);

    const plan = buildAudioRollPlan(notation, this.plugin.settings);
    const session = this.createRapierSession(plan);

    this.activeSession = session;

    if (this.plugin.settings.audioShake) {
      this.playShake(session);
    }

    if (this.plugin.settings.audioRollingTail) {
      this.startRollingBed(session);
      this.startLowNoiseBed(session);
    }

    this.startSessionLoop(session);
  }

  finishRoll(_result: RollResult, observedDurationMs: number) {
    const session = this.activeSession;

    if (!session || session.disposed) {
      return;
    }

    session.observedDurationMs = observedDurationMs;

    if (session.finishRequestedAt === null) {
      session.finishRequestedAt = performance.now();
    }
  }

  private async ensureReady(): Promise<boolean> {
    if (this.disposed || !this.plugin.settings.enableAudio) {
      return false;
    }

    if (!this.context) {
      const AudioCtor =
        window.AudioContext ??
        (window as Window & { webkitAudioContext?: AudioContextConstructor })
          .webkitAudioContext;

      if (!AudioCtor) {
        this.noticeInitFailure("TTRPG Dice: Web Audio wird in dieser Umgebung nicht unterstützt.");
        return false;
      }

      try {
        this.context = new AudioCtor();
        this.masterGain = this.context.createGain();
        this.compressor = this.context.createDynamicsCompressor();
        this.noiseBuffer = createWhiteNoiseBuffer(this.context, 1.2);

        this.masterGain.gain.value = Math.max(
          0.0001,
          this.plugin.settings.audioMasterVolume
        );

        this.compressor.threshold.value = -18;
        this.compressor.knee.value = 12;
        this.compressor.ratio.value = 6;
        this.compressor.attack.value = 0.003;
        this.compressor.release.value = 0.18;

        this.masterGain.connect(this.compressor);
        this.compressor.connect(this.context.destination);
      } catch (error) {
        console.error("[TTRPG Tools Dice] Audio init failed:", error);
        this.noticeInitFailure("TTRPG Dice: Audio-Kontext konnte nicht initialisiert werden.");
        this.context = null;
        this.masterGain = null;
        this.compressor = null;
        this.noiseBuffer = null;
        return false;
      }
    }

    try {
      if (this.context.state === "suspended") {
        await this.context.resume();
      }
    } catch (error) {
      console.error("[TTRPG Tools Dice] Audio resume failed:", error);
      return false;
    }

    if (this.masterGain) {
      this.masterGain.gain.setTargetAtTime(
        Math.max(0.0001, this.plugin.settings.audioMasterVolume),
        this.context.currentTime,
        0.02
      );
    }

    return this.ensureRapierReady();
  }

  private async ensureRapierReady(): Promise<boolean> {
    if (this.rapier) {
      return true;
    }

    if (this.rapierInitPromise) {
      return this.rapierInitPromise;
    }

    this.rapierInitPromise = (async () => {
      try {
        await (RAPIER as any).init();
        this.rapier = RAPIER as any;
        return true;
      } catch (error) {
        console.error("[TTRPG Tools Dice] Rapier init failed:", error);
        this.noticeInitFailure("TTRPG Dice: Rapier konnte nicht initialisiert werden.");
        this.rapier = null;
        return false;
      } finally {
        this.rapierInitPromise = null;
      }
    })();

    return this.rapierInitPromise;
  }

  private createRapierSession(plan: AudioRollPlan): RapierAudioSession {
    const rapier = this.rapier!;
    const surfacePreset = getAudioSurfacePreset(plan.surface);
    const diePreset = getDieAudioPreset(plan.sides);

    const world = new rapier.World({ x: 0, y: -14.5, z: 0 });
    world.timestep = 1 / 120;

    const eventQueue = new rapier.EventQueue(true);
    const trayColliders = this.createStaticTray(world, surfacePreset);
    const { bodies, colliders } = this.createDiceBodies(world, plan, diePreset, surfacePreset);

    return {
      plan,
      surfacePreset,
      diePreset,
      startedAt: performance.now(),
      observedDurationMs: null,
      finishRequestedAt: null,
      disposed: false,
      world,
      eventQueue,
      trayColliders,
      diceBodies: bodies,
      diceColliders: colliders,
      timer: null,
      lastTickAt: performance.now(),
      accumulatorMs: 0,
      activeContactPairs: new Set<string>(),
      pairLastImpactAt: new Map<string, number>(),
      rollingSource: null,
      rollingGain: null,
      rollingBandpass: null,
      rollingLowpass: null,
      rollingPanner: null,
      lowNoiseSource: null,
      lowNoiseGain: null,
      lowNoiseHighpass: null,
      lowNoiseBandpass: null,
      lowNoiseLowpass: null,
      lowNoisePanner: null
    };
  }

  private createStaticTray(
    world: any,
    surfacePreset: DiceAudioSurfacePreset
  ): any[] {
    const rapier = this.rapier!;
    const halfW = 2.8;
    const halfD = 2.0;
    const wallThickness = 0.12;
    const wallHeight = 0.7;

    const base = world.createCollider(
      rapier.ColliderDesc.cuboid(halfW, 0.12, halfD)
        .setTranslation(0, -0.12, 0)
        .setFriction(surfacePreset.friction)
        .setRestitution(surfacePreset.restitution * 0.7)
    );

    const leftWall = world.createCollider(
      rapier.ColliderDesc.cuboid(wallThickness, wallHeight, halfD)
        .setTranslation(-halfW - wallThickness, wallHeight - 0.02, 0)
        .setFriction(surfacePreset.friction * 0.92)
        .setRestitution(surfacePreset.restitution)
    );

    const rightWall = world.createCollider(
      rapier.ColliderDesc.cuboid(wallThickness, wallHeight, halfD)
        .setTranslation(halfW + wallThickness, wallHeight - 0.02, 0)
        .setFriction(surfacePreset.friction * 0.92)
        .setRestitution(surfacePreset.restitution)
    );

    const frontWall = world.createCollider(
      rapier.ColliderDesc.cuboid(halfW, wallHeight, wallThickness)
        .setTranslation(0, wallHeight - 0.02, halfD + wallThickness)
        .setFriction(surfacePreset.friction * 0.92)
        .setRestitution(surfacePreset.restitution)
    );

    const backWall = world.createCollider(
      rapier.ColliderDesc.cuboid(halfW, wallHeight, wallThickness)
        .setTranslation(0, wallHeight - 0.02, -halfD - wallThickness)
        .setFriction(surfacePreset.friction * 0.92)
        .setRestitution(surfacePreset.restitution)
    );

    return [base, leftWall, rightWall, frontWall, backWall];
  }

  private createDiceBodies(
    world: any,
    plan: AudioRollPlan,
    diePreset: DiceAudioDiePreset,
    surfacePreset: DiceAudioSurfacePreset
  ): { bodies: any[]; colliders: any[] } {
    const rapier = this.rapier!;
    const bodies: any[] = [];
    const colliders: any[] = [];

    const forceThreshold = this.getContactForceThreshold(plan, diePreset);

    for (let i = 0; i < plan.totalDice; i++) {
      const spawnX = randRange(-0.9, 0.9) + (i % 2 === 0 ? -0.15 : 0.15);
      const spawnY = 1.3 + i * 0.22;
      const spawnZ = randRange(-0.8, 0.8);

      const bodyDesc = rapier.RigidBodyDesc.dynamic()
        .setTranslation(spawnX, spawnY, spawnZ)
        .setLinearDamping(diePreset.linearDamping + surfacePreset.friction * 0.02)
        .setAngularDamping(diePreset.angularDamping + surfacePreset.friction * 0.01)
        .setCanSleep(true)
        .setCcdEnabled(true);

      const body = world.createRigidBody(bodyDesc);

      const colliderDesc = buildDieColliderDesc(
        rapier,
        plan.sides,
        diePreset.radius
      )
        .setDensity(diePreset.density)
        .setFriction(clamp((diePreset.friction + surfacePreset.friction) * 0.5, 0.05, 2))
        .setRestitution(clamp((diePreset.restitution + surfacePreset.restitution) * 0.5, 0, 1))
        .setActiveEvents(
          rapier.ActiveEvents.COLLISION_EVENTS |
          rapier.ActiveEvents.CONTACT_FORCE_EVENTS
        )
        .setContactForceEventThreshold(forceThreshold);

      const collider = world.createCollider(colliderDesc, body);

      const spread = 1 + i * 0.12;
      const forward = 2.2 + plan.throwForce * 0.48;
      const upward = 1.2 + plan.throwForce * 0.18;
      const side = randRange(-1.3, 1.3) * spread;

      body.setLinvel(
        {
          x: side,
          y: upward + randRange(-0.35, 0.55),
          z: forward + randRange(-0.7, 0.9)
        },
        true
      );

      body.setAngvel(
        {
          x: randRange(-10, 10) * (0.8 + plan.throwForce * 0.12),
          y: randRange(-10, 10) * (0.8 + plan.throwForce * 0.12),
          z: randRange(-10, 10) * (0.8 + plan.throwForce * 0.12)
        },
        true
      );

      bodies.push(body);
      colliders.push(collider);
    }

    return { bodies, colliders };
  }

  private getContactForceThreshold(
    plan: AudioRollPlan,
    diePreset: DiceAudioDiePreset
  ): number {
    return clamp(
      0.12 +
        this.plugin.settings.audioImpactThreshold * 1.35 +
        plan.totalDice * 0.05 +
        diePreset.density * 0.06,
      0.08,
      2.5
    );
  }

  private startSessionLoop(session: RapierAudioSession) {
    session.lastTickAt = performance.now();

    session.timer = window.setInterval(() => {
      this.tickSession(session);
    }, 1000 / 60);
  }

  private tickSession(session: RapierAudioSession) {
    if (session.disposed) {
      return;
    }

    const now = performance.now();
    const deltaMs = clamp(now - session.lastTickAt, 0, 40);
    session.lastTickAt = now;
    session.accumulatorMs += deltaMs;

    while (session.accumulatorMs >= 1000 / 120) {
      session.world.step(session.eventQueue);
      session.accumulatorMs -= 1000 / 120;
      this.drainRapierEvents(session);
    }

    this.updateRollingBedFromPhysics(session);
    this.updateLowNoiseBedFromContacts(session);

    if (this.shouldStopSession(session, now)) {
      if (this.activeSession === session) {
        this.activeSession = null;
      }

      this.destroySession(session, false);
    }
  }

  private drainRapierEvents(session: RapierAudioSession) {
    session.eventQueue.drainCollisionEvents(
      (handle1: number, handle2: number, started: boolean) => {
        const key = pairKey(handle1, handle2);

        if (started) {
          session.activeContactPairs.add(key);
        } else {
          session.activeContactPairs.delete(key);
        }
      }
    );

    session.eventQueue.drainContactForceEvents((event: any) => {
      const handle1 = Number(event.collider1?.() ?? 0);
      const handle2 = Number(event.collider2?.() ?? 0);
      const key = pairKey(handle1, handle2);

      const totalForceMagnitude = Number(event.totalForceMagnitude?.() ?? 0);
      const maxForceMagnitude = Number(event.maxForceMagnitude?.() ?? totalForceMagnitude);
      const direction = event.maxForceDirection?.() ?? { x: 0, y: 1, z: 0 };

      const impact = this.normalizeImpactMagnitude(
        session,
        totalForceMagnitude,
        maxForceMagnitude
      );

      if (impact < this.plugin.settings.audioImpactThreshold) {
        return;
      }

      const now = performance.now();
      const lastAt = session.pairLastImpactAt.get(key) ?? 0;
      const cooldownMs = clamp(
        12 + (1 - clamp(impact, 0, 1)) * 34,
        10,
        46
      );

      if (now - lastAt < cooldownMs) {
        return;
      }

      session.pairLastImpactAt.set(key, now);

      this.playImpactFromSession(
        session,
        impact,
        false,
        direction,
        totalForceMagnitude,
        maxForceMagnitude
      );
    });
  }

  private normalizeImpactMagnitude(
    session: RapierAudioSession,
    totalForceMagnitude: number,
    maxForceMagnitude: number
  ): number {
    const expected =
      2.6 +
      session.plan.throwForce * 0.9 +
      session.plan.totalDice * 0.28 +
      session.diePreset.density * 0.65 +
      session.surfacePreset.hardness * 0.8;

    const composite = totalForceMagnitude * 0.72 + maxForceMagnitude * 0.58;
    return clamp(
      Math.log2(1 + composite) / Math.log2(1 + expected * 7.5),
      0,
      1.15
    );
  }

  private shouldStopSession(
    session: RapierAudioSession,
    now: number
  ): boolean {
    const allSleeping = session.diceBodies.every((body) => {
      try {
        return !body?.isValid?.() || body.isSleeping();
      } catch {
        return true;
      }
    });

    if (session.finishRequestedAt !== null) {
      const timeSinceFinish = now - session.finishRequestedAt;
      const hardStopAfter = clamp(
        (session.observedDurationMs ?? session.plan.durationHintMs) * 0.18,
        180,
        520
      );

      if (allSleeping && timeSinceFinish > 120) {
        return true;
      }

      if (timeSinceFinish > hardStopAfter) {
        return true;
      }
    }

    if (now - session.startedAt > session.plan.durationHintMs * 2.2) {
      return true;
    }

    return false;
  }

  private playShake(session: RapierAudioSession) {
    if (!this.context || !this.masterGain || !this.noiseBuffer) {
      return;
    }

    const ctx = this.context;
    const now = ctx.currentTime + 0.002;
    const bursts = Math.min(3, Math.max(1, Math.round(session.plan.totalDice / 2)));

    for (let i = 0; i < bursts; i++) {
      const source = ctx.createBufferSource();
      const highpass = ctx.createBiquadFilter();
      const lowpass = ctx.createBiquadFilter();
      const gain = ctx.createGain();
      const panner = ctx.createStereoPanner();
      const burstNow = now + i * 0.045;
      const duration = 0.05 + session.plan.totalDice * 0.015;
      const level =
        (0.01 + session.plan.totalDice * 0.0028) *
        (this.plugin.settings.audioShake ? 1 : 0);

      source.buffer = this.noiseBuffer;
      source.playbackRate.value = 1.12 + randRange(-0.08, 0.08);
      highpass.type = "highpass";
      highpass.frequency.value = 260;
      lowpass.type = "lowpass";
      lowpass.frequency.value = 2200 + session.surfacePreset.brightness * 1800;
      panner.pan.value = randRange(-0.25, 0.25);

      gain.gain.setValueAtTime(0.0001, burstNow);
      gain.gain.linearRampToValueAtTime(level, burstNow + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, burstNow + duration);

      source.connect(highpass);
      highpass.connect(lowpass);
      lowpass.connect(gain);
      gain.connect(panner);
      panner.connect(this.masterGain);

      source.start(burstNow);
      source.stop(burstNow + duration + 0.01);

      window.setTimeout(() => {
        safeDisconnect(source, highpass, lowpass, gain, panner);
      }, Math.ceil((duration + 0.08) * 1000));
    }
  }

  private startRollingBed(session: RapierAudioSession) {
    if (!this.context || !this.masterGain || !this.noiseBuffer) {
      return;
    }

    const ctx = this.context;
    const source = ctx.createBufferSource();
    const bandpass = ctx.createBiquadFilter();
    const lowpass = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    const panner = ctx.createStereoPanner();

    source.buffer = this.noiseBuffer;
    source.loop = true;
    source.playbackRate.value = 0.72 + session.plan.totalDice * 0.02;

    bandpass.type = "bandpass";
    bandpass.frequency.value = session.surfacePreset.rollBandHz;
    bandpass.Q.value = session.surfacePreset.rollQ;

    lowpass.type = "lowpass";
    lowpass.frequency.value = session.surfacePreset.rollLowpassHz;

    gain.gain.value = 0.0001;
    panner.pan.value = 0;

    source.connect(bandpass);
    bandpass.connect(lowpass);
    lowpass.connect(gain);
    gain.connect(panner);
    panner.connect(this.masterGain);

    source.start();

    session.rollingSource = source;
    session.rollingGain = gain;
    session.rollingBandpass = bandpass;
    session.rollingLowpass = lowpass;
    session.rollingPanner = panner;
  }

  private startLowNoiseBed(session: RapierAudioSession) {
    if (!this.context || !this.masterGain || !this.noiseBuffer) {
      return;
    }

    const ctx = this.context;
    const source = ctx.createBufferSource();
    const highpass = ctx.createBiquadFilter();
    const bandpass = ctx.createBiquadFilter();
    const lowpass = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    const panner = ctx.createStereoPanner();

    source.buffer = this.noiseBuffer;
    source.loop = true;
    source.playbackRate.value = 0.9 + session.surfacePreset.hardness * 0.22;

    highpass.type = "highpass";
    highpass.frequency.value = lerp(120, 420, session.surfacePreset.hardness);

    bandpass.type = "bandpass";
    bandpass.frequency.value = lerp(520, 2100, session.surfacePreset.brightness);
    bandpass.Q.value = 0.9 + session.surfacePreset.hardness * 0.7;

    lowpass.type = "lowpass";
    lowpass.frequency.value = lerp(1800, 7000, session.surfacePreset.brightness);

    gain.gain.value = 0.0001;
    panner.pan.value = 0;

    source.connect(highpass);
    highpass.connect(bandpass);
    bandpass.connect(lowpass);
    lowpass.connect(gain);
    gain.connect(panner);
    panner.connect(this.masterGain);

    source.start();

    session.lowNoiseSource = source;
    session.lowNoiseHighpass = highpass;
    session.lowNoiseBandpass = bandpass;
    session.lowNoiseLowpass = lowpass;
    session.lowNoiseGain = gain;
    session.lowNoisePanner = panner;
  }

  private updateRollingBedFromPhysics(session: RapierAudioSession) {
    if (
      !this.context ||
      !session.rollingGain ||
      !session.rollingBandpass ||
      !session.rollingLowpass ||
      !session.rollingPanner
    ) {
      return;
    }

    const ctx = this.context;

    let rollingProxy = 0;
    let activeBodies = 0;
    let panAccumulator = 0;

    for (const body of session.diceBodies) {
      if (!body?.isValid?.()) continue;

      const linvel = body.linvel();
      const angvel = body.angvel();
      const pos = body.translation();

      const horizontalSpeed = Math.sqrt(linvel.x * linvel.x + linvel.z * linvel.z);
      const angularSpeed = vectorMagnitude3(angvel);
      const localProxy =
        horizontalSpeed +
        angularSpeed * session.diePreset.radius * 0.22;

      if (localProxy > 0.02 && pos.y < 0.9) {
        rollingProxy += localProxy;
        activeBodies += 1;
        panAccumulator += clamp(pos.x / 2.2, -1, 1);
      }
    }

    const contactFactor = session.activeContactPairs.size > 0 ? 1 : 0;
    const avgPan = activeBodies > 0 ? panAccumulator / activeBodies : 0;
    const settling = rollingProxy < 0.45 || activeBodies === 0;

    const targetGain = this.plugin.settings.audioRollingTail
      ? clamp(
          rollingProxy *
            contactFactor *
            (settling ? 0.018 : 0.04) *
            (0.82 + session.surfacePreset.hardness * 0.26),
          0.0001,
          0.15
        )
      : 0.0001;

    session.rollingGain.gain.cancelScheduledValues(ctx.currentTime);
    session.rollingGain.gain.setTargetAtTime(
      targetGain,
      ctx.currentTime,
      settling ? 0.08 : 0.035
    );

    session.rollingBandpass.frequency.setTargetAtTime(
      session.surfacePreset.rollBandHz *
        (0.9 + rollingProxy * 0.08 + session.diePreset.brightness * 0.12),
      ctx.currentTime,
      0.04
    );

    session.rollingLowpass.frequency.setTargetAtTime(
      session.surfacePreset.rollLowpassHz *
        (0.68 + rollingProxy * 0.16 + session.surfacePreset.brightness * 0.1),
      ctx.currentTime,
      0.05
    );

    session.rollingPanner.pan.setTargetAtTime(
      clamp(
        avgPan * this.plugin.settings.audioStereoWidth,
        -1,
        1
      ),
      ctx.currentTime,
      0.08
    );
  }

  private updateLowNoiseBedFromContacts(session: RapierAudioSession) {
    if (
      !this.context ||
      !session.lowNoiseGain ||
      !session.lowNoiseHighpass ||
      !session.lowNoiseBandpass ||
      !session.lowNoiseLowpass ||
      !session.lowNoisePanner
    ) {
      return;
    }

    const ctx = this.context;

    let normalImpulseSum = 0;
    let tangentImpulseSum = 0;
    let tangentVelocitySum = 0;
    let solverContacts = 0;
    let manifoldCount = 0;
    let panAccumulator = 0;
    let panSamples = 0;
    let wallBias = 0;
    let floorBias = 0;

    const accumulatePair = (c1: any, c2: any) => {
      session.world.contactPair(c1, c2, (manifold: any) => {
        manifoldCount += 1;

        const normal = manifold.normal?.() ?? { x: 0, y: 1, z: 0 };
        const verticalness = Math.abs(normal.y);
        floorBias += verticalness;
        wallBias += 1 - verticalness;

        const numContacts = Number(manifold.numContacts?.() ?? 0);
        const numSolverContacts = Number(manifold.numSolverContacts?.() ?? 0);

        for (let i = 0; i < numContacts; i++) {
          const n = Math.abs(Number(manifold.contactImpulse?.(i) ?? 0));
          const tx = Number(manifold.contactTangentImpulseX?.(i) ?? 0);
          const ty = Number(manifold.contactTangentImpulseY?.(i) ?? 0);

          normalImpulseSum += n;
          tangentImpulseSum += Math.sqrt(tx * tx + ty * ty);
        }

        for (let i = 0; i < numSolverContacts; i++) {
          const tangentVelocity =
            manifold.solverContactTangentVelocity?.(i) ?? { x: 0, y: 0, z: 0 };
          const point =
            manifold.solverContactPoint?.(i) ?? { x: 0, y: 0, z: 0 };

          tangentVelocitySum += vectorMagnitude3(tangentVelocity);
          panAccumulator += clamp(point.x / 2.4, -1, 1);
          panSamples += 1;
          solverContacts += 1;
        }
      });
    };

    for (let i = 0; i < session.diceColliders.length; i++) {
      const dieCollider = session.diceColliders[i];

      for (const trayCollider of session.trayColliders) {
        accumulatePair(dieCollider, trayCollider);
      }

      for (let j = i + 1; j < session.diceColliders.length; j++) {
        accumulatePair(dieCollider, session.diceColliders[j]);
      }
    }

    let slowMotionProxy = 0;
    let slowMotionBodies = 0;

    for (const body of session.diceBodies) {
      if (!body?.isValid?.()) continue;

      const pos = body.translation();
      if (pos.y > 1.0) continue;

      const linvel = body.linvel();
      const angvel = body.angvel();

      const horizontalSpeed = Math.sqrt(linvel.x * linvel.x + linvel.z * linvel.z);
      const angularSpeed = vectorMagnitude3(angvel) * session.diePreset.radius * 0.18;
      const local = horizontalSpeed * 0.85 + angularSpeed * 0.15;

      if (local > 0.005 && local < 0.8) {
        slowMotionProxy += local;
        slowMotionBodies += 1;
      }
    }

    const avgPan = panSamples > 0 ? panAccumulator / panSamples : 0;
    const floorRatio =
      floorBias + wallBias > 0 ? floorBias / (floorBias + wallBias) : 0.7;

    const tangentialComponent =
      tangentImpulseSum * 0.9 +
      tangentVelocitySum * 0.45 +
      slowMotionProxy * 0.4;

    const normalComponent = normalImpulseSum * 0.1;

    const microEnergy = clamp(
      tangentialComponent * 0.018 +
      normalComponent * 0.01 +
      solverContacts * 0.003,
      0,
      1.2
    );

    const hasMicroContact =
      manifoldCount > 0 &&
      (solverContacts > 0 || tangentImpulseSum > 0.001 || slowMotionBodies > 0);

    const targetGain = this.plugin.settings.audioRollingTail && hasMicroContact
      ? clamp(
          microEnergy *
            (0.55 + session.surfacePreset.friction * 0.18) *
            (0.75 + session.diePreset.hardness * 0.2),
          0.0001,
          0.06
        )
      : 0.0001;

    session.lowNoiseGain.gain.cancelScheduledValues(ctx.currentTime);
    session.lowNoiseGain.gain.setTargetAtTime(
      targetGain,
      ctx.currentTime,
      targetGain > 0.002 ? 0.045 : 0.12
    );

    session.lowNoiseHighpass.frequency.setTargetAtTime(
      lerp(
        100,
        520,
        session.surfacePreset.hardness * 0.55 + floorRatio * 0.15
      ),
      ctx.currentTime,
      0.05
    );

    session.lowNoiseBandpass.frequency.setTargetAtTime(
      lerp(
        420,
        2600,
        session.surfacePreset.brightness * 0.55 +
          session.diePreset.brightness * 0.25 +
          clamp(microEnergy, 0, 1) * 0.2
      ),
      ctx.currentTime,
      0.04
    );

    session.lowNoiseBandpass.Q.setTargetAtTime(
      0.8 + session.surfacePreset.hardness * 0.8 + clamp(microEnergy, 0, 1) * 0.6,
      ctx.currentTime,
      0.05
    );

    session.lowNoiseLowpass.frequency.setTargetAtTime(
      lerp(
        1200,
        8500,
        session.surfacePreset.brightness * 0.6 +
          floorRatio * 0.1 +
          clamp(microEnergy, 0, 1) * 0.3
      ),
      ctx.currentTime,
      0.06
    );

    session.lowNoisePanner.pan.setTargetAtTime(
      clamp(avgPan * this.plugin.settings.audioStereoWidth, -1, 1),
      ctx.currentTime,
      0.08
    );
  }

  private playImpactFromSession(
    session: RapierAudioSession,
    impulse: number,
    terminal: boolean,
    direction: { x: number; y: number; z: number },
    totalForceMagnitude: number,
    maxForceMagnitude: number
  ) {
    if (
      !this.context ||
      !this.masterGain ||
      !this.noiseBuffer ||
      impulse < this.plugin.settings.audioImpactThreshold
    ) {
      return;
    }

    const ctx = this.context;
    const now = ctx.currentTime + 0.002;
    const preset = session.surfacePreset;
    const diePreset = session.diePreset;

    const normalized = clamp(
      (impulse - this.plugin.settings.audioImpactThreshold) /
        Math.max(0.001, 1 - this.plugin.settings.audioImpactThreshold),
      0.02,
      1
    );

    const transientWeight = clamp(
      Math.log2(1 + maxForceMagnitude) / Math.log2(1 + totalForceMagnitude + 1),
      0.2,
      1
    );

    const source = ctx.createBufferSource();
    const panner = ctx.createStereoPanner();
    const transientHighpass = ctx.createBiquadFilter();
    const transientLowpass = ctx.createBiquadFilter();
    const transientGain = ctx.createGain();

    const derivedPan =
      Math.abs(direction.x) > 0.12
        ? clamp(direction.x * this.plugin.settings.audioStereoWidth, -1, 1)
        : randRange(
            -this.plugin.settings.audioStereoWidth * 0.4,
            this.plugin.settings.audioStereoWidth * 0.4
          );

    const pitchScale =
      0.92 +
      Math.log2(session.plan.sides) / 18 +
      diePreset.brightness * 0.06 +
      randRange(-0.04, 0.04);

    panner.pan.value = derivedPan;

    source.buffer = this.noiseBuffer;
    source.playbackRate.value =
      0.84 +
      normalized * 0.26 +
      transientWeight * 0.14 +
      randRange(-0.05, 0.05);

    transientHighpass.type = "highpass";
    transientHighpass.frequency.value = lerp(
      260,
      1600,
      preset.brightness * 0.55 + diePreset.hardness * 0.25 + transientWeight * 0.2
    );

    transientLowpass.type = "lowpass";
    transientLowpass.frequency.value = lerp(
      1500,
      9200,
      preset.brightness * 0.5 + normalized * 0.3 + diePreset.brightness * 0.2
    );

    transientGain.gain.setValueAtTime(0.0001, now);
    transientGain.gain.linearRampToValueAtTime(
      0.02 + normalized * 0.11 + transientWeight * 0.02,
      now + 0.0025
    );
    transientGain.gain.exponentialRampToValueAtTime(
      0.0001,
      now + (terminal ? 0.095 : 0.05) + normalized * 0.03
    );

    source.connect(transientHighpass);
    transientHighpass.connect(transientLowpass);
    transientLowpass.connect(transientGain);
    transientGain.connect(panner);

    let longestDecay = 0.14;

    for (let i = 0; i < preset.resonances.length; i++) {
      const bandpass = ctx.createBiquadFilter();
      const gain = ctx.createGain();
      const baseFrequency = preset.resonances[i];
      const decayTime =
        (0.028 + normalized * 0.06) *
        (1 + i * 0.36) *
        (0.92 + preset.ring);

      const bandGain =
        (0.016 + normalized * 0.07) *
        (1 - i * 0.16) *
        (0.84 + diePreset.hardness * 0.24) *
        (terminal ? 1.08 : 1);

      bandpass.type = "bandpass";
      bandpass.frequency.value = baseFrequency * pitchScale * (1 + i * 0.01);
      bandpass.Q.value = 4.6 + i * 1.7 + normalized * 3.2;

      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(bandGain, now + 0.0015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + decayTime);

      source.connect(bandpass);
      bandpass.connect(gain);
      gain.connect(panner);

      longestDecay = Math.max(longestDecay, decayTime);
    }

    if (preset.ring > 0.05) {
      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();
      const oscFrequency = preset.resonances[0] * 0.72 * pitchScale;

      oscillator.type = preset.hardness > 0.85 ? "triangle" : "sine";
      oscillator.frequency.value = oscFrequency;

      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(
        normalized * 0.018 * preset.ring * (0.7 + transientWeight * 0.5),
        now + 0.002
      );
      gain.gain.exponentialRampToValueAtTime(
        0.0001,
        now + 0.08 + normalized * 0.08
      );

      oscillator.connect(gain);
      gain.connect(panner);
      oscillator.start(now);
      oscillator.stop(now + 0.2);

      longestDecay = Math.max(longestDecay, 0.2);
    }

    panner.connect(this.masterGain);

    source.start(now);
    source.stop(now + 0.085);

    window.setTimeout(() => {
      safeDisconnect(source, transientHighpass, transientLowpass, transientGain, panner);
    }, Math.ceil((longestDecay + 0.12) * 1000));
  }

  private stopActiveSession(immediate: boolean) {
    if (!this.activeSession) {
      return;
    }

    const session = this.activeSession;
    this.activeSession = null;
    this.destroySession(session, immediate);
  }

  private destroySession(session: RapierAudioSession, immediate: boolean) {
    if (session.disposed) {
      return;
    }

    session.disposed = true;

    if (session.timer !== null) {
      window.clearInterval(session.timer);
      session.timer = null;
    }

    if (this.context && session.rollingGain) {
      const now = this.context.currentTime;
      session.rollingGain.gain.cancelScheduledValues(now);
      session.rollingGain.gain.setTargetAtTime(
        0.0001,
        now,
        immediate ? 0.01 : 0.06
      );
    }

    if (this.context && session.lowNoiseGain) {
      const now = this.context.currentTime;
      session.lowNoiseGain.gain.cancelScheduledValues(now);
      session.lowNoiseGain.gain.setTargetAtTime(
        0.0001,
        now,
        immediate ? 0.01 : 0.08
      );
    }

    if (session.rollingSource) {
      safeStop(
        session.rollingSource,
        this.context
          ? this.context.currentTime + (immediate ? 0.02 : 0.18)
          : 0
      );
    }

    if (session.lowNoiseSource) {
      safeStop(
        session.lowNoiseSource,
        this.context
          ? this.context.currentTime + (immediate ? 0.03 : 0.22)
          : 0
      );
    }

    window.setTimeout(() => {
      safeDisconnect(
        session.rollingSource,
        session.rollingBandpass,
        session.rollingLowpass,
        session.rollingGain,
        session.rollingPanner,
        session.lowNoiseSource,
        session.lowNoiseHighpass,
        session.lowNoiseBandpass,
        session.lowNoiseLowpass,
        session.lowNoiseGain,
        session.lowNoisePanner
      );
    }, immediate ? 80 : 360);

    try {
      session.eventQueue?.free?.();
    } catch {
      // Ignore.
    }

    try {
      session.world?.free?.();
    } catch {
      // Ignore.
    }
  }

  private noticeInitFailure(message: string) {
    const now = Date.now();

    if (now - this.initFailedNoticeAt > 5000) {
      new Notice(message);
      this.initFailedNoticeAt = now;
    }
  }
}

class DiceSettingsModal extends Modal {
  plugin: TtrpgToolsDicePlugin;

  constructor(app: App, plugin: TtrpgToolsDicePlugin) {
    super(app);
    this.plugin = plugin;
  }

  onOpen() {
    void this.openAsync();
  }

  async openAsync() {
    await this.plugin.refreshAvailableThemes();

    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("ttrpg-dice-settings-modal");

    contentEl.createEl("h2", {
      text: "Dice Quick Settings"
    });

    renderSettings(contentEl, this.plugin, async () => {
      await this.plugin.saveSettings();
    });

    new Setting(contentEl)
      .addButton((button) => {
        button
          .setButtonText("Schließen")
          .setCta()
          .onClick(() => {
            this.close();
          });
      });
  }

  onClose() {
    this.contentEl.empty();
  }
}

class DicePluginSettingTab extends PluginSettingTab {
  plugin: TtrpgToolsDicePlugin;

  constructor(app: App, plugin: TtrpgToolsDicePlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    void this.displayAsync();
  }

  async displayAsync() {
    await this.plugin.refreshAvailableThemes();

    const { containerEl } = this;
    containerEl.empty();

    containerEl.createEl("h2", {
      text: "TTRPG Tools: Dice"
    });

    renderSettings(containerEl, this.plugin, async () => {
      await this.plugin.saveSettings();
    });
  }
}

function renderSettings(
  containerEl: HTMLElement,
  plugin: TtrpgToolsDicePlugin,
  onChange: () => Promise<void>
) {
  const themeOptions = plugin.availableThemes.length > 0
    ? plugin.availableThemes
    : ["default"];

  new Setting(containerEl)
    .setName("Default notation")
    .setDesc("Wird für Quick Roll und beim Öffnen des Pane verwendet.")
    .addText((text) => {
      text
        .setPlaceholder("1d20")
        .setValue(plugin.settings.defaultNotation)
        .onChange(async (value) => {
          plugin.settings.defaultNotation = normalizeNotation(value) || "1d20";
          await onChange();
        });
    });

  new Setting(containerEl)
    .setName("Theme")
    .setDesc("Zeigt nur Themes an, die unter assets/themes ein theme.config.json haben.")
    .addDropdown((dropdown) => {
      for (const themeName of themeOptions) {
        dropdown.addOption(themeName, formatThemeLabel(themeName));
      }

      const selectedTheme = themeOptions.includes(plugin.settings.theme)
        ? plugin.settings.theme
        : (themeOptions.includes("default") ? "default" : themeOptions[0]);

      dropdown
        .setValue(selectedTheme)
        .onChange(async (value) => {
          plugin.settings.theme = value;
          await onChange();
        });
    });

  new Setting(containerEl)
    .setName("Theme color")
    .setDesc("Farbe für Color-basierte Themes und Default-Würfel.")
    .addColorPicker((picker) => {
      picker
        .setValue(plugin.settings.themeColor)
        .onChange(async (value) => {
          plugin.settings.themeColor = value;
          await onChange();
        });
    });

  new Setting(containerEl)
    .setName("Dice scale")
    .setDesc("Größe der Würfel. Original-DiceBox liegt ungefähr bei 5.")
    .addSlider((slider) => {
      slider
        .setLimits(2, 10, 1)
        .setValue(plugin.settings.scale)
        .setDynamicTooltip()
        .onChange(async (value) => {
          plugin.settings.scale = value;
          await onChange();
        });
    });

  new Setting(containerEl)
    .setName("Throw force")
    .setDesc("Stärke des Wurfs. Original-DiceBox liegt ungefähr bei 5.")
    .addSlider((slider) => {
      slider
        .setLimits(1, 15, 1)
        .setValue(plugin.settings.throwForce)
        .setDynamicTooltip()
        .onChange(async (value) => {
          plugin.settings.throwForce = value;
          await onChange();
        });
    });

  new Setting(containerEl)
    .setName("Enable shadows")
    .setDesc("Aktiviert Schatten in der 3D-Szene.")
    .addToggle((toggle) => {
      toggle
        .setValue(plugin.settings.enableShadows)
        .onChange(async (value) => {
          plugin.settings.enableShadows = value;
          await onChange();
        });
    });

  new Setting(containerEl)
    .setName("Use OffscreenCanvas")
    .setDesc("Aktiviert DiceBox OffscreenCanvas/Worker-Rendering.")
    .addToggle((toggle) => {
      toggle
        .setValue(plugin.settings.offscreen)
        .onChange(async (value) => {
          plugin.settings.offscreen = value;
          await onChange();

          new Notice(
            "TTRPG Dice: OffscreenCanvas-Änderungen werden nach Plugin-Neustart am sichersten übernommen."
          );
        });
    });

  new Setting(containerEl)
    .setName("Show result in status bar")
    .setDesc("Zeigt den letzten Wurf unten in der Obsidian-Statusbar.")
    .addToggle((toggle) => {
      toggle
        .setValue(plugin.settings.showStatusBarResult)
        .onChange(async (value) => {
          plugin.settings.showStatusBarResult = value;
          await onChange();
          plugin.updateStatusBar();
        });
    });

  new Setting(containerEl)
    .setName("History size")
    .setDesc("Anzahl der Würfe, die im Pane angezeigt werden.")
    .addSlider((slider) => {
      slider
        .setLimits(1, 50, 1)
        .setValue(plugin.settings.keepHistory)
        .setDynamicTooltip()
        .onChange(async (value) => {
          plugin.settings.keepHistory = value;
          await onChange();
        });
    });

  containerEl.createEl("h3", {
    text: "Rapier collision audio"
  });

  new Setting(containerEl)
    .setName("Enable audio")
    .setDesc("Nutze Rapier-Kollisionen und Contact-Force-Events für Würfelgeräusche.")
    .addToggle((toggle) => {
      toggle
        .setValue(plugin.settings.enableAudio)
        .onChange(async (value) => {
          plugin.settings.enableAudio = value;
          await onChange();
        });
    });

  new Setting(containerEl)
    .setName("Surface preset")
    .setDesc("Bestimmt Reibung, Sprungverhalten und Resonanzen des Untergrunds.")
    .addDropdown((dropdown) => {
      dropdown
        .addOption("felt", "Felt / Spielmatte")
        .addOption("wood", "Wood / Tisch")
        .addOption("stone", "Stone / Keramik")
        .addOption("metal", "Metal / Tray")
        .setValue(plugin.settings.audioSurface)
        .onChange(async (value) => {
          plugin.settings.audioSurface = value as DiceAudioSurface;
          await onChange();
        });
    });

  new Setting(containerEl)
    .setName("Master volume")
    .setDesc("Gesamtlautstärke des Audio-Layers.")
    .addSlider((slider) => {
      slider
        .setLimits(0, 100, 1)
        .setValue(Math.round(plugin.settings.audioMasterVolume * 100))
        .setDynamicTooltip()
        .onChange(async (value) => {
          plugin.settings.audioMasterVolume = clamp(value / 100, 0, 1);
          await onChange();
        });
    });

  new Setting(containerEl)
    .setName("Impact threshold")
    .setDesc("Unterdrückt sehr kleine Force-Events.")
    .addSlider((slider) => {
      slider
        .setLimits(1, 75, 1)
        .setValue(Math.round(plugin.settings.audioImpactThreshold * 100))
        .setDynamicTooltip()
        .onChange(async (value) => {
          plugin.settings.audioImpactThreshold = clamp(value / 100, 0.01, 0.75);
          await onChange();
        });
    });

  new Setting(containerEl)
    .setName("Stereo width")
    .setDesc("Seitliche Streuung der Kontakte.")
    .addSlider((slider) => {
      slider
        .setLimits(0, 100, 1)
        .setValue(Math.round(plugin.settings.audioStereoWidth * 100))
        .setDynamicTooltip()
        .onChange(async (value) => {
          plugin.settings.audioStereoWidth = clamp(value / 100, 0, 1);
          await onChange();
        });
    });

  new Setting(containerEl)
    .setName("Shake layer")
    .setDesc("Leises Schütteln vor dem ersten Kontakt.")
    .addToggle((toggle) => {
      toggle
        .setValue(plugin.settings.audioShake)
        .onChange(async (value) => {
          plugin.settings.audioShake = value;
          await onChange();
        });
    });

  new Setting(containerEl)
    .setName("Rolling tail")
    .setDesc("Kontinuierliche Roll-/Schabgeräusche inklusive Low-Noise-Settling-Schicht.")
    .addToggle((toggle) => {
      toggle
        .setValue(plugin.settings.audioRollingTail)
        .onChange(async (value) => {
          plugin.settings.audioRollingTail = value;
          await onChange();
        });
    });
}

function buildAudioRollPlan(
  notation: string,
  settings: TtrpgDiceSettings
): AudioRollPlan {
  const parsed = parseNotation(notation);

  return {
    notation,
    count: parsed.count,
    sides: parsed.sides,
    modifier: parsed.modifier,
    totalDice: parsed.count,
    durationHintMs: clamp(
      650 +
        parsed.count * 115 +
        settings.throwForce * 85 +
        settings.scale * 28 +
        Math.log2(parsed.sides) * 45,
      650,
      2600
    ),
    throwForce: settings.throwForce,
    scale: settings.scale,
    surface: settings.audioSurface
  };
}

function getAudioSurfacePreset(surface: DiceAudioSurface): DiceAudioSurfacePreset {
  return DICE_AUDIO_SURFACE_PRESETS[surface] ?? DICE_AUDIO_SURFACE_PRESETS.felt;
}

function getDieAudioPreset(sides: number): DiceAudioDiePreset {
  return DICE_AUDIO_DIE_PRESETS[sides] ?? DICE_AUDIO_DIE_PRESETS[20];
}

function normalizeNotation(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "")
    .replace(/d%/g, "d100")
    .replace(/d00/g, "d100");
}

function isSupportedSimpleNotation(notation: string): boolean {
  return /^(\d*)d(4|6|8|10|12|20|100)([+-]\d+)?$/.test(notation);
}

function parseNotation(notation: string): {
  count: number;
  sides: number;
  modifier: number;
} {
  const match = notation.match(/^(\d*)d(4|6|8|10|12|20|100)([+-]\d+)?$/);

  if (!match) {
    throw new Error(`Unsupported notation: ${notation}`);
  }

  const count = match[1] ? Number(match[1]) : 1;
  const sides = Number(match[2]);
  const modifier = match[3] ? Number(match[3]) : 0;

  if (count < 1 || count > 100) {
    throw new Error("Dice count must be between 1 and 100.");
  }

  return {
    count,
    sides,
    modifier
  };
}

function rollFallback(notation: string): RollResult {
  const parsed = parseNotation(notation);
  const rolls: number[] = [];

  for (let i = 0; i < parsed.count; i++) {
    rolls.push(randomInt(1, parsed.sides));
  }

  const subtotal = rolls.reduce((sum, value) => sum + value, 0);
  const total = subtotal + parsed.modifier;

  return {
    notation,
    total,
    details: formatRollDetails(rolls, parsed.modifier),
    source: "fallback",
    timestamp: Date.now()
  };
}

function randomInt(min: number, max: number): number {
  const range = max - min + 1;

  if (window.crypto?.getRandomValues) {
    const array = new Uint32Array(1);
    window.crypto.getRandomValues(array);
    return min + (array[0] % range);
  }

  return min + Math.floor(Math.random() * range);
}

function buildDiceBoxRollResult(raw: unknown, notation: string): RollResult {
  const parsed = parseNotation(notation);
  const values = extractDiceBoxDieValues(raw).slice(0, parsed.count);

  const total =
    values.length >= parsed.count
      ? values.reduce((sum, value) => sum + value, 0) + parsed.modifier
      : null;

  const details =
    values.length >= parsed.count
      ? formatRollDetails(values, parsed.modifier)
      : "3D-Wurf abgeschlossen, aber Einzelwerte konnten nicht sauber gelesen werden.";

  return {
    notation,
    total,
    details,
    source: "dice-box",
    timestamp: Date.now(),
    raw
  };
}

function extractDiceBoxDieValues(value: unknown, out: number[] = []): number[] {
  if (!value) {
    return out;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      extractDiceBoxDieValues(item, out);
    }
    return out;
  }

  if (typeof value !== "object") {
    return out;
  }

  const record = value as Record<string, unknown>;

  if (isDiceBoxDieResult(record)) {
    out.push(record.value as number);
    return out;
  }

  for (const nested of Object.values(record)) {
    extractDiceBoxDieValues(nested, out);
  }

  return out;
}

function isDiceBoxDieResult(record: Record<string, unknown>): boolean {
  if (typeof record.value !== "number" || !Number.isFinite(record.value)) {
    return false;
  }

  const hasDieIdentity =
    typeof record.sides === "number" ||
    typeof record.sides === "string" ||
    typeof record.dieType === "string" ||
    typeof record.rollId === "number" ||
    typeof record.rollId === "string";

  if (!hasDieIdentity) {
    return false;
  }

  if (
    Array.isArray(record.rolls) ||
    Array.isArray(record.results) ||
    Array.isArray(record.dice)
  ) {
    return false;
  }

  return true;
}

function formatRollDetails(rolls: number[], modifier: number): string {
  const modifierText =
    modifier === 0
      ? ""
      : modifier > 0
        ? ` + ${modifier}`
        : ` - ${Math.abs(modifier)}`;

  return `[${rolls.join(", ")}]${modifierText}`;
}

function formatTime(timestamp: number): string {
  const date = new Date(timestamp);

  return date.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  });
}

function formatThemeLabel(themeName: string): string {
  return themeName
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

function getSafeDiceTheme(theme: string): string {
  return String(theme || "default");
}

function getThemeMeshUrl(
  assetPath: string,
  theme: string,
  config: DiceThemeConfig
): string {
  if (typeof config.meshFile === "string" && config.meshFile.length > 0) {
    return `${assetPath}themes/${theme}/${config.meshFile}`;
  }

  return `${assetPath}themes/default/default.json`;
}

function buildDieColliderDesc(
  rapier: any,
  sides: number,
  radius: number
): any {
  switch (sides) {
    case 4:
      return rapier.ColliderDesc.convexHull(
        toFloat32Points(scaleVerticesToRadius(createTetrahedronVertices(), radius))
      );

    case 6:
      return rapier.ColliderDesc.roundCuboid(
        radius * 0.88,
        radius * 0.88,
        radius * 0.88,
        radius * 0.03
      );

    case 8:
      return rapier.ColliderDesc.convexHull(
        toFloat32Points(scaleVerticesToRadius(createOctahedronVertices(), radius))
      );

    case 10:
    case 100:
      return rapier.ColliderDesc.convexHull(
        toFloat32Points(scaleVerticesToRadius(createPentagonalTrapezohedronVertices(), radius))
      );

    case 12:
      return rapier.ColliderDesc.convexHull(
        toFloat32Points(scaleVerticesToRadius(createDodecahedronVertices(), radius))
      );

    case 20:
    default:
      return rapier.ColliderDesc.convexHull(
        toFloat32Points(scaleVerticesToRadius(createIcosahedronVertices(), radius))
      );
  }
}

function createTetrahedronVertices(): Array<[number, number, number]> {
  return [
    [1, 1, 1],
    [-1, -1, 1],
    [-1, 1, -1],
    [1, -1, -1]
  ];
}

function createOctahedronVertices(): Array<[number, number, number]> {
  return [
    [1, 0, 0],
    [-1, 0, 0],
    [0, 1, 0],
    [0, -1, 0],
    [0, 0, 1],
    [0, 0, -1]
  ];
}

function createIcosahedronVertices(): Array<[number, number, number]> {
  const phi = (1 + Math.sqrt(5)) / 2;

  return [
    [-1, phi, 0],
    [1, phi, 0],
    [-1, -phi, 0],
    [1, -phi, 0],
    [0, -1, phi],
    [0, 1, phi],
    [0, -1, -phi],
    [0, 1, -phi],
    [phi, 0, -1],
    [phi, 0, 1],
    [-phi, 0, -1],
    [-phi, 0, 1]
  ];
}

function createDodecahedronVertices(): Array<[number, number, number]> {
  const phi = (1 + Math.sqrt(5)) / 2;
  const invPhi = 1 / phi;

  return [
    [1, 1, 1],
    [1, 1, -1],
    [1, -1, 1],
    [1, -1, -1],
    [-1, 1, 1],
    [-1, 1, -1],
    [-1, -1, 1],
    [-1, -1, -1],

    [0, invPhi, phi],
    [0, invPhi, -phi],
    [0, -invPhi, phi],
    [0, -invPhi, -phi],

    [invPhi, phi, 0],
    [invPhi, -phi, 0],
    [-invPhi, phi, 0],
    [-invPhi, -phi, 0],

    [phi, 0, invPhi],
    [phi, 0, -invPhi],
    [-phi, 0, invPhi],
    [-phi, 0, -invPhi]
  ];
}

function createPentagonalTrapezohedronVertices(): Array<[number, number, number]> {
  const vertices: Array<[number, number, number]> = [];
  const r = 0.95;
  const h = 0.62;

  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    const b = a + Math.PI / 5;

    vertices.push([Math.cos(a) * r, h, Math.sin(a) * r]);
    vertices.push([Math.cos(b) * r, -h, Math.sin(b) * r]);
  }

  return vertices;
}

function scaleVerticesToRadius(
  vertices: Array<[number, number, number]>,
  targetRadius: number
): Array<[number, number, number]> {
  let maxLen = 0;

  for (const [x, y, z] of vertices) {
    maxLen = Math.max(maxLen, Math.sqrt(x * x + y * y + z * z));
  }

  const scale = maxLen > 0 ? targetRadius / maxLen : 1;

  return vertices.map(([x, y, z]) => [x * scale, y * scale, z * scale]);
}

function toFloat32Points(vertices: Array<[number, number, number]>): Float32Array {
  const flat: number[] = [];

  for (const [x, y, z] of vertices) {
    flat.push(x, y, z);
  }

  return new Float32Array(flat);
}

async function canFetch(url: string): Promise<boolean> {
  try {
    const response = await fetch(url, {
      method: "HEAD",
      cache: "no-store"
    });

    return response.ok;
  } catch (error) {
    console.error("[TTRPG Tools Dice] Fetch test failed:", url, error);
    return false;
  }
}

async function fetchJson<T>(url: string): Promise<T | null> {
  try {
    const response = await fetch(url, {
      cache: "no-store"
    });

    if (!response.ok) {
      return null;
    }

    return (await response.json()) as T;
  } catch (error) {
    console.error("[TTRPG Tools Dice] JSON fetch failed:", url, error);
    return null;
  }
}

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string
): Promise<T> {
  let timeoutId: number | undefined;

  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutId = window.setTimeout(() => {
      reject(new Error(message));
    }, timeoutMs);
  });

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timeoutId !== undefined) {
      window.clearTimeout(timeoutId);
    }
  }
}

function nextAnimationFrame(): Promise<void> {
  return new Promise((resolve) => {
    window.requestAnimationFrame(() => resolve());
  });
}

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

function createWhiteNoiseBuffer(
  context: AudioContext,
  durationSeconds: number
): AudioBuffer {
  const frameCount = Math.max(
    1,
    Math.floor(context.sampleRate * durationSeconds)
  );
  const buffer = context.createBuffer(1, frameCount, context.sampleRate);
  const data = buffer.getChannelData(0);

  for (let i = 0; i < frameCount; i++) {
    data[i] = Math.random() * 2 - 1;
  }

  return buffer;
}

function safeStop(
  node: AudioScheduledSourceNode | null | undefined,
  when?: number
) {
  try {
    if (typeof when === "number") {
      node?.stop(when);
    } else {
      node?.stop();
    }
  } catch {
    // Ignore stop errors.
  }
}

function safeDisconnect(
  ...nodes: Array<{ disconnect?: () => void } | null | undefined>
) {
  for (const node of nodes) {
    try {
      node?.disconnect?.();
    } catch {
      // Ignore disconnect errors.
    }
  }
}

function coerceBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function vectorMagnitude3(value: { x: number; y: number; z: number }): number {
  return Math.sqrt(value.x * value.x + value.y * value.y + value.z * value.z);
}

function pairKey(a: number, b: number): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function lerp(start: number, end: number, t: number): number {
  return start + (end - start) * clamp(t, 0, 1);
}

function randRange(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

class LocalDiceAssetServer {
  root: string;
  server: http.Server | null = null;
  url: string | null = null;

  constructor(root: string) {
    this.root = path.resolve(root);
  }

  async start(): Promise<void> {
    if (this.server && this.url) {
      return;
    }

    this.server = http.createServer((req, res) => {
      this.handleRequest(req, res);
    });

    await new Promise<void>((resolve, reject) => {
      this.server!.once("error", reject);

      this.server!.listen(0, "127.0.0.1", () => {
        this.server!.off("error", reject);

        const address = this.server!.address();

        if (!address || typeof address === "string") {
          reject(new Error("Could not determine DiceBox asset server port."));
          return;
        }

        this.url = `http://127.0.0.1:${address.port}/`;
        resolve();
      });
    });
  }

  async stop(): Promise<void> {
    if (!this.server) {
      return;
    }

    const server = this.server;
    this.server = null;
    this.url = null;

    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }

  handleRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse
  ) {
    this.setCorsHeaders(res);

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, {
        "Content-Type": "text/plain; charset=utf-8"
      });
      res.end("Method not allowed");
      return;
    }

    try {
      const requestUrl = new URL(req.url ?? "/", "http://127.0.0.1");
      const relativePath = decodeURIComponent(requestUrl.pathname).replace(/^\/+/, "");

      const filePath = path.resolve(path.join(this.root, relativePath));

      if (!this.isInsideRoot(filePath)) {
        res.writeHead(403, {
          "Content-Type": "text/plain; charset=utf-8"
        });
        res.end("Forbidden");
        return;
      }

      if (!fs.existsSync(filePath)) {
        res.writeHead(404, {
          "Content-Type": "text/plain; charset=utf-8"
        });
        res.end("Not found");
        return;
      }

      const stat = fs.statSync(filePath);

      if (!stat.isFile()) {
        res.writeHead(404, {
          "Content-Type": "text/plain; charset=utf-8"
        });
        res.end("Not found");
        return;
      }

      res.writeHead(200, {
        "Content-Type": getMimeType(filePath),
        "Content-Length": stat.size,
        "Cache-Control": "no-store"
      });

      if (req.method === "HEAD") {
        res.end();
        return;
      }

      fs.createReadStream(filePath).pipe(res);
    } catch (error) {
      console.error("[TTRPG Tools Dice] Asset server error:", error);

      res.writeHead(500, {
        "Content-Type": "text/plain; charset=utf-8"
      });
      res.end("Internal server error");
    }
  }

  setCorsHeaders(res: http.ServerResponse) {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "*");
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
  }

  isInsideRoot(filePath: string): boolean {
    const rootWithSeparator = this.root.endsWith(path.sep)
      ? this.root
      : `${this.root}${path.sep}`;

    return filePath === this.root || filePath.startsWith(rootWithSeparator);
  }
}

function getMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();

  switch (ext) {
    case ".json":
      return "application/json; charset=utf-8";
    case ".js":
      return "text/javascript; charset=utf-8";
    case ".wasm":
      return "application/wasm";
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".webp":
      return "image/webp";
    case ".gif":
      return "image/gif";
    case ".svg":
      return "image/svg+xml";
    case ".env":
    case ".bin":
      return "application/octet-stream";
    default:
      return "application/octet-stream";
  }
}