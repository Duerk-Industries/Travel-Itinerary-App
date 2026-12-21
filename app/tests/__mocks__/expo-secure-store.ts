const values = new Map<string, string>();
export const WHEN_UNLOCKED_THIS_DEVICE_ONLY = 6;
export const getItemAsync = jest.fn(async (key: string) => values.get(key) ?? null);
export const setItemAsync = jest.fn(async (key: string, value: string) => { values.set(key, value); });
export const deleteItemAsync = jest.fn(async (key: string) => { values.delete(key); });
