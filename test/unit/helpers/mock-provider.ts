import { ProviderApiError, type TodoProvider } from '../../../src/providers/provider';
import type {
  CreateTodoInput,
  FetchChangesResult,
  RemoteTodoItem,
  UpdateTodoInput,
} from '../../../src/types';

export class MockTodoProvider implements TodoProvider {
  readonly id = 'mock';
  remote = new Map<string, RemoteTodoItem>();
  deletedIds: string[] = [];
  nextId = 100;
  syncTagCounter = 1;
  fetchCalls: Array<string | null | undefined> = [];
  createInputs: CreateTodoInput[] = [];
  updateInputs: UpdateTodoInput[] = [];
  deleteCalls: Array<{ id: string; tag: string }> = [];
  incrementalItemsOverride: RemoteTodoItem[] | null = null;
  failNextDeleteId: string | null = null;
  failNextCreateTitle: string | null = null;

  isAuthenticated(): boolean {
    return true;
  }

  fetchChanges(syncTag?: string | null): Promise<FetchChangesResult> {
    this.fetchCalls.push(syncTag);
    const isFullSync = !syncTag;
    const deleted = [...this.deletedIds];
    this.deletedIds = [];
    const items =
      !isFullSync && this.incrementalItemsOverride !== null
        ? this.incrementalItemsOverride.map((i) => ({ ...i }))
        : Array.from(this.remote.values()).map((i) => ({ ...i }));
    this.incrementalItemsOverride = null;
    return Promise.resolve({
      items,
      deletedIds: deleted,
      nextSyncTag: `tag-${this.syncTagCounter++}`,
      isFullSync,
    });
  }

  createTodo(input: CreateTodoInput): Promise<RemoteTodoItem> {
    this.createInputs.push({ ...input });
    if (this.failNextCreateTitle && input.title === this.failNextCreateTitle) {
      this.failNextCreateTitle = null;
      return Promise.reject(
        new ProviderApiError('Simulated remote create error', 400),
      );
    }
    const id = String(this.nextId++);
    const now = Date.now();
    const item: RemoteTodoItem = {
      id,
      tag: `etag-${id}`,
      title: input.title,
      completed: input.completed,
      completedAt: input.completed ? now : null,
      dueAt: input.dueAt,
      firstRemindAt: input.dueAt,
      recurrence: input.recurrence,
      createdAt: input.createdAt && input.createdAt > 0 ? input.createdAt : now,
      updatedAt: now,
      subtasks: input.subtasks,
      notes: input.notes,
    };
    this.remote.set(id, item);
    return Promise.resolve(item);
  }

  updateTodo(input: UpdateTodoInput): Promise<RemoteTodoItem> {
    this.updateInputs.push({ ...input });
    const existing = this.remote.get(input.id);
    const now = Date.now();
    const item: RemoteTodoItem = {
      id: input.id,
      tag: `etag-${input.id}-updated`,
      title: input.title,
      completed: input.completed,
      completedAt: input.completed ? now : null,
      dueAt: input.dueAt,
      firstRemindAt: input.dueAt,
      recurrence: input.recurrence,
      createdAt:
        existing?.createdAt ??
        (input.createdAt && input.createdAt > 0 ? input.createdAt : now),
      updatedAt: now,
      subtasks: input.subtasks,
      notes: input.notes,
    };
    this.remote.set(input.id, item);
    return Promise.resolve(item);
  }

  deleteTodo(id: string, tag: string): Promise<void> {
    this.deleteCalls.push({ id, tag });
    if (this.failNextDeleteId === id) {
      this.failNextDeleteId = null;
      return Promise.reject(new Error(`Simulated delete error for ${id}`));
    }
    this.remote.delete(id);
    return Promise.resolve();
  }
}
