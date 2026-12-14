import { ConditionDef, DialogueLogEntry } from './schema';

const MAX_JOURNAL_ENTRIES = 60;

/**
 * Encapsulates mutable narrative state: flags, numeric counters, inventory,
 * visited scenes, rotating reply/cycle cursors, per-scene entity states, and
 * the dialogue journal.
 */
export class GameState {
  public score = 0;
  public inventory: string[] = [];
  public flags: Record<string, boolean> = {};
  public vars: Record<string, number> = {};
  public visitedScenes = new Set<string>();
  public fallbackTurns: Record<string, number> = {};
  public cycleTurns: Record<string, number> = {};
  public entityStates: Record<string, Record<string, string>> = {};
  public journal: DialogueLogEntry[] = [];

  public reset(
    initialInventory: string[],
    initialFlags: Record<string, boolean>,
    initialVars?: Record<string, number>
  ): void {
    this.score = 0;
    this.inventory = [...initialInventory];
    this.flags = { ...initialFlags };
    this.vars = { ...(initialVars ?? {}) };
    this.visitedScenes.clear();
    this.fallbackTurns = {};
    this.cycleTurns = {};
    this.entityStates = {};
    this.journal = [];
  }

  public getVar(key: string): number {
    return this.vars[key] ?? 0;
  }

  public setVar(key: string, value: number): void {
    this.vars[key] = value;
  }

  public incVar(key: string, by = 1): number {
    const next = (this.vars[key] ?? 0) + by;
    this.vars[key] = next;
    return next;
  }

  public nextCycleIndex(key: string, count: number): number {
    if (count <= 0) return 0;
    const cur = this.cycleTurns[key] ?? 0;
    this.cycleTurns[key] = cur + 1;
    return cur % count;
  }

  public getEntityState(sceneId: string, entityId: string): string | undefined {
    return this.entityStates[sceneId]?.[entityId];
  }

  public setEntityState(sceneId: string, entityId: string, state: string): void {
    if (!this.entityStates[sceneId]) this.entityStates[sceneId] = {};
    this.entityStates[sceneId][entityId] = state;
  }

  public recordDialogue(speaker: string | undefined, text: string, sceneName: string): void {
    const trimmed = text.trim();
    if (!trimmed) return;
    const who = speaker?.trim() || 'Narrator';
    const last = this.journal[this.journal.length - 1];
    if (last && last.speaker === who && last.text === trimmed) return;
    this.journal.push({ speaker: who, text: trimmed, sceneName });
    if (this.journal.length > MAX_JOURNAL_ENTRIES) {
      this.journal.splice(0, this.journal.length - MAX_JOURNAL_ENTRIES);
    }
  }

  public evalCondition(cond?: ConditionDef): boolean {
    if (!cond) return true;
    if (cond.flag && !this.flags[cond.flag]) return false;
    if (cond.notFlag && this.flags[cond.notFlag]) return false;
    if (cond.hasItem && !this.inventory.includes(cond.hasItem)) return false;
    if (cond.notHasItem && this.inventory.includes(cond.notHasItem)) return false;
    if (cond.visited && !this.visitedScenes.has(cond.visited)) return false;
    if (cond.notVisited && this.visitedScenes.has(cond.notVisited)) return false;
    if (cond.varEq && this.getVar(cond.varEq.key) !== cond.varEq.value) return false;
    if (cond.varNeq && this.getVar(cond.varNeq.key) === cond.varNeq.value) return false;
    if (cond.varGt && !(this.getVar(cond.varGt.key) > cond.varGt.value)) return false;
    if (cond.varGte && !(this.getVar(cond.varGte.key) >= cond.varGte.value)) return false;
    if (cond.varLt && !(this.getVar(cond.varLt.key) < cond.varLt.value)) return false;
    if (cond.varLte && !(this.getVar(cond.varLte.key) <= cond.varLte.value)) return false;
    if (cond.all && !cond.all.every((c) => this.evalCondition(c))) return false;
    if (cond.any && !cond.any.some((c) => this.evalCondition(c))) return false;
    if (cond.not && this.evalCondition(cond.not)) return false;
    return true;
  }
}
