// Cette règle ne s'applique qu'au carnet historique d'un build statique public.
declare const __LEGACY_CONSULTATION_BUILD__: boolean
export function isLegacyConsultation(): boolean {
  return __LEGACY_CONSULTATION_BUILD__ && !(import.meta.env.VITE_TRANSACTIONAL_PORTAL === '1' && (location.pathname === '/espace-local/' || location.pathname === '/espace-local/index.html'))
}
export function assertLegacyProgramWritable(): void {
  if (isLegacyConsultation()) throw new Error('Le programme historique est en consultation. Préparez un transfert pour poursuivre les modifications dans l’espace local.')
}
