/** A contract being edited: a line of text selected, a passage highlighted, a signature. */
export function HeroPicture() {
  const line = (x: number, y: number, width: number) => <rect key={`${x}-${y}`} x={x} y={y} width={width} height="9" rx="4.5" fill="#d9dfeb" />;
  return (
    <svg className="picture-hero" viewBox="0 0 560 560" preserveAspectRatio="xMidYMin slice" role="img" aria-label="A document whose text is being changed, highlighted and signed">
      <defs><clipPath id="hero-field"><rect width="560" height="560" rx="28" /></clipPath></defs>
      <g clipPath="url(#hero-field)">
        <rect width="560" height="560" fill="#1a56ff" />
        <circle cx="500" cy="70" r="210" fill="#3b71ff" />
        <circle cx="40" cy="540" r="170" fill="#0b43e0" />
        <g transform="rotate(-5 280 300)">
          <rect x="132" y="86" width="340" height="560" rx="10" fill="#0b3bc4" opacity="0.55" transform="translate(14 18)" />
          <path d="M112 86a10 10 0 0 1 10-10h282l58 58v510H112z" fill="#fff" />
          <path d="M404 76l58 58h-48a10 10 0 0 1-10-10z" fill="#cfdcff" />
          <text x="146" y="142" fontSize="27" fontWeight="800" letterSpacing="-0.8" fill="#0f1420">Rental agreement</text>
          {line(146, 164, 150)}
          <rect x="138" y="196" width="272" height="42" rx="7" fill="#eaf0ff" stroke="#1a56ff" strokeWidth="2.5" />
          <text x="150" y="224" fontSize="20" fontWeight="600" fill="#0f1420">From 1 March 2027</text>
          <rect x="328" y="205" width="2.5" height="24" fill="#1a56ff" />
          {[[138, 196], [410, 196], [138, 238], [410, 238]].map(([x, y]) => <circle key={`${x}${y}`} cx={x} cy={y} r="5.5" fill="#fff" stroke="#1a56ff" strokeWidth="2.5" />)}
          {line(146, 264, 278)}{line(146, 284, 250)}
          <rect x="142" y="304" width="236" height="24" rx="3" fill="#ffd83d" />
          <text x="148" y="322" fontSize="16" fontWeight="600" fill="#0f1420">The deposit is one month.</text>
          {line(146, 346, 282)}{line(146, 366, 206)}
          <path d="M150 446c14-34 32-46 35-31 4 19-28 43-22 47 9 6 27-38 38-36 9 2-8 29 1 31 11 2 17-28 27-27 8 1-4 25 5 26 12 2 25-38 40-42 10-3-7 37 4 38 13 1 23-22 57-21" fill="none" stroke="#1a56ff" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
          <rect x="146" y="474" width="210" height="2" fill="#0f1420" />
          <text x="146" y="496" fontSize="14" fill="#5a6275">Signed by the tenant</text>
        </g>
      </g>
    </svg>
  );
}
