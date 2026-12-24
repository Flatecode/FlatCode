export function startHttp(token?: string): Promise<{ url: string; setToken: (token: string) => void; close: () => void }>
