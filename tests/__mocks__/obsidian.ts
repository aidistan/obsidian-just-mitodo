export async function requestUrl(): Promise<never> {
  throw new Error('requestUrl must be mocked in unit tests');
}

export function getLanguage(): string {
  return 'en';
}

export const Platform = {
  isDesktopApp: true,
  isMobileApp: false,
};
