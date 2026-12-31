export async function requestUrl(): Promise<never> {
  throw new Error('requestUrl must be mocked in unit tests');
}

export function getLanguage(): string {
  return 'en';
}

export function normalizePath(path: string): string {
  return path
    .replace(/\\/g, '/')
    .replace(/\/{2,}/g, '/')
    .replace(/^\/+|\/+$/g, '');
}

export const Platform = {
  isDesktopApp: true,
  isMobileApp: false,
};
