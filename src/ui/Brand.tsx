/** Drawn as paths so the wordmark is identical across platforms, including offline. */
export function Wordmark() {
  return <svg class="tc-type" viewBox="0 0 610 104" role="img" aria-label="Echo Pier" fill="currentColor">
    <g transform="translate(22 2) skewX(-12)" fill-rule="evenodd">
      <path d="M0 0H68V21H24V39H62L53 59H24V79H68V100H0Z"/>
      <path d="M90 0H145V34H121V21H99V79H121V66H145V100H90L75 85V15Z"/>
      <path d="M153 0H177V39H200V0H224V100H200V59H177V100H153Z"/>
      <path d="M248 0H290L305 15V85L290 100H248L233 85V15ZM257 21V79H281V21Z"/>
      <g fill="var(--accent-orange, #ff613b)">
        <path d="M332 0H389L404 15V51L389 66H356V100H332ZM356 21V45H380V21Z"/>
        <path d="M412 0H436V100H412Z"/>
        <path d="M445 0H513V21H469V39H507L498 59H469V79H513V100H445Z"/>
        <path d="M521 0H576L591 15V48L577 62L594 100H567L554 65H545V100H521ZM545 21V45H567V21Z"/>
      </g>
    </g>
  </svg>
}

export function Insignia() {
  return <svg viewBox="0 0 50 42" width="44" height="38" aria-hidden="true">
    <path d="M11 3H49L41 11H7ZM5 17H36L28 25H1ZM16 31H24L16 39H0L4 31Z" fill="currentColor"/>
    <path d="M43 15H50L33 39H22Z" fill="#ff613b"/>
  </svg>
}
