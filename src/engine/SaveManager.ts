import { EngineSettings, SaveFile } from './schema';

export class SaveManager {
  private prefix: string;
  public readonly slotCount = 12;

  constructor(storagePrefix: string) {
    this.prefix = storagePrefix;
  }

  private slotKey(slot: number): string {
    return `${this.prefix}_save_slot_${slot}`;
  }

  private autosaveKey(): string {
    return `${this.prefix}_autosave`;
  }

  private settingsKey(): string {
    return `${this.prefix}_settings`;
  }

  public saveSlot(slot: number, data: SaveFile): void {
    try {
      localStorage.setItem(this.slotKey(slot), JSON.stringify(data));
      localStorage.setItem(this.autosaveKey(), JSON.stringify(data));
    } catch {
      // ignore quota errors
    }
  }

  public saveAutosave(data: SaveFile): void {
    try {
      localStorage.setItem(this.autosaveKey(), JSON.stringify(data));
    } catch {
      // ignore
    }
  }

  public loadSlot(slot: number): SaveFile | null {
    try {
      const raw = localStorage.getItem(this.slotKey(slot));
      if (!raw) return null;
      return JSON.parse(raw) as SaveFile;
    } catch {
      return null;
    }
  }

  public listSlots(): Array<SaveFile | null> {
    const res: Array<SaveFile | null> = [];
    for (let i = 1; i <= this.slotCount; i++) {
      res.push(this.loadSlot(i));
    }
    return res;
  }

  public loadLatest(): SaveFile | null {
    try {
      const autoRaw = localStorage.getItem(this.autosaveKey());
      let best: SaveFile | null = autoRaw ? (JSON.parse(autoRaw) as SaveFile) : null;
      for (const s of this.listSlots()) {
        if (!s) continue;
        if (!best || s.savedAt > best.savedAt) {
          best = s;
        }
      }
      return best;
    } catch {
      return null;
    }
  }

  public hasAnySave(): boolean {
    return this.loadLatest() !== null;
  }

  public saveSettings(settings: EngineSettings): void {
    try {
      localStorage.setItem(this.settingsKey(), JSON.stringify(settings));
    } catch {
      // ignore
    }
  }

  public loadSettings(defaults: EngineSettings): EngineSettings {
    try {
      const raw = localStorage.getItem(this.settingsKey());
      if (!raw) return { ...defaults };
      return { ...defaults, ...(JSON.parse(raw) as Partial<EngineSettings>) };
    } catch {
      return { ...defaults };
    }
  }

  public exportToJsonFile(data: SaveFile): void {
    const blob = new Blob([JSON.stringify(data, null, 2)], {
      type: 'application/json'
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${this.prefix}-save-${data.sceneId}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  public importFromJsonFile(): Promise<SaveFile | null> {
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.json,application/json';
      input.onchange = async () => {
        const file = input.files?.[0];
        if (!file) {
          resolve(null);
          return;
        }
        try {
          const text = await file.text();
          const parsed = JSON.parse(text) as SaveFile;
          if (parsed && typeof parsed.sceneId === 'string' && Array.isArray(parsed.inventory)) {
            resolve(parsed);
          } else {
            resolve(null);
          }
        } catch {
          resolve(null);
        }
      };
      input.click();
    });
  }
}
