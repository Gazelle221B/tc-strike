import { memo } from 'preact/compat'

/* Original side profiles, muzzle to the right. Gaps between the parts are the stencil bridges. */
const profiles = [
  // Blade
  ['M8 25l5-6h37l3 3v9l-3 2H13z', 'M57 16h5v21h-5z', 'M66 20h64l22 9-22 5H66z'],
  // P-9
  ['M42 11h72v3h4v8H42l-4-4z', 'M46 25h55v6H77l-4 5h-9l-6 0z', 'M44 25h17l-8 22H33z', 'M66 34h13v3l-4 4H63z'],
  // Vesper
  ['M4 14h26v4H12v13H4z', 'M34 12h58l4 4v13H72l-3 5H58l-1-5H34z', 'M42 33h13l-5 13H37z', 'M73 32h12l3 15H77z', 'M100 15h24v11h-24z', 'M127 18h20v5h-20z', 'M48 6h30v3H48z'],
  // Halcyon
  ['M2 17l24-4v12l-15 9H2z', 'M29 13h51l3 3v13H61l-3 4h-9l-1-4H29z', 'M37 32h12l-5 13H32z', 'M63 32h13l7 12-10 4z', 'M87 13h36v13H87z', 'M126 16h20v4h-20z', 'M148 14h9v8h-9z', 'M38 6h28v4H38z', 'M112 7h4v4h-4z'],
  // Longbow
  ['M1 19l27-3 6 3v9l-14 2-4 7H1z', 'M37 17h44v11H53l-4 4H37z', 'M39 34h10l-4 11H34z', 'M58 31h14v8H60z', 'M84 18h26v8H84z', 'M113 20h36v3h-36z', 'M151 18h8v7h-8z', 'M42 5h9l3 2h22l4-3h11v10H80l-4-3H54l-3 2h-9z', 'M97 29h3l-6 17h-4z', 'M103 29h3l6 17h-4z'],
]
const armor = ['M58 5l10 4c6 5 18 5 24 0l10-4 8 13-9 7v5H59v-5l-9-7z', 'M59 33h42v6l-6 7H65l-6-7z']

export const WeaponProfile = memo(({ id, class: className = '' }: { id: number; class?: string }) => {
  const paths = id === 10 ? armor : profiles[id]
  return paths ? <svg class={'weapon-profile ' + className} viewBox="0 0 160 50" fill="currentColor" aria-hidden="true">
    {paths.map((d) => <path key={d} d={d} />)}
  </svg> : null
})
