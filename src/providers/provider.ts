import type {
  CreateTodoInput,
  FetchChangesResult,
  RemoteTodoItem,
  UpdateTodoInput,
} from '../types';

export class AuthExpiredError extends Error {
  constructor(message = 'Authentication expired') {
    super(message);
    this.name = 'AuthExpiredError';
  }
}

export class ProviderApiError extends Error {
  constructor(
    message: string,
    public readonly httpStatus?: number,
    public readonly apiCode?: number | string,
    public readonly retryable?: boolean,
  ) {
    super(message);
    this.name = 'ProviderApiError';
  }
}

export interface TodoProvider {
  readonly id: string;
  isAuthenticated(): boolean;
  fetchChanges(syncTag?: string | null): Promise<FetchChangesResult>;
  createTodo(input: CreateTodoInput): Promise<RemoteTodoItem>;
  updateTodo(input: UpdateTodoInput): Promise<RemoteTodoItem>;
  deleteTodo(id: string, tag: string): Promise<void>;
}
