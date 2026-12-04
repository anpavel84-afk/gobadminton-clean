/** Initial content must belong to the current city after the city catalogue settles. */
export function initialGamesReady(input: { hydrated: boolean; cityStatus: string; selectedCityId: string | null; gamesStatus: string; gamesKey: string; expectedGamesKey: string }): boolean {
  if (!input.hydrated || (input.cityStatus !== 'ready' && input.cityStatus !== 'error')) return false;
  if (input.cityStatus === 'error' || !input.selectedCityId) return true;
  return input.gamesKey === input.expectedGamesKey && (input.gamesStatus === 'ready' || input.gamesStatus === 'error');
}

export function initialShellReady(input: { hydrated: boolean; storageError: boolean; authStatus: string; path: string }): boolean {
  return input.hydrated && !input.storageError && input.authStatus !== 'hydrating' && input.path !== '/';
}
