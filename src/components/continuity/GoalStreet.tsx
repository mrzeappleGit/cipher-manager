/** Pixel illustrations for the goal and mission labels. */
export function GoalStamp() {
  return (
    <svg className="goal-stamp" viewBox="0 0 48 24" aria-hidden="true" shapeRendering="crispEdges">
      <path fill="#142342" d="M0 0h48v24H0z" />
      <path fill="#274c70" d="M0 9h48v15H0z" />
      <path fill="#477795" d="M0 13h48v11H0z" />
      <path fill="#fce3a2" d="M34 6h5v1h2v2h1v5h-1v2h-2v1h-5v-1h-2v-2h-1V9h1V7h2z" />
      <path fill="#c4f7ec" d="M6 3h1v1h1v1H7v1H6V5H5V4h1zm8 4h1v1h-1zm27-5h1v1h-1zM3 9h1v1H3z" />
      <path fill="#132d48" d="M0 16h5v-2h3v-2h3v2h3v2h3v2h17v-2h4v-2h3v-2h3v2h4v10H0z" />
      <path fill="#0d1a31" d="M3 24v-2h3v-2h3v-2h3v-2h3v-2h3v-2h3v-2h6v2h3v2h3v2h3v2h3v2h3v2h3v2z" />
      <path fill="#59cbb8" d="M5 24v-2h3v-2h3v-2h3v-2h3v-2h3v-2h3v-2h3v2h-2v3h-3v2h-2v3h-3v2h-2v2z" />
      <path fill="#e1f9e5" d="M17 16v-2h3v-2h3V3h1v7h3v2h3v2h-4v-1h-2v2h-3v-1h-1v2z" />
      <path fill="#ff8558" d="M24 3h5v1h4v1h-1v1h1v1h-5V6h-4z" />
    </svg>
  );
}

/** Narrow cartridge label for a row of the mission index. */
export function MissionStamp() {
  return (
    <svg className="mission-stamp" viewBox="0 0 22 26" aria-hidden="true" shapeRendering="crispEdges">
      <path fill="#172e47" d="M1 1h17v2h2v2h1v20H1z" />
      <path fill="#54667b" d="M2 2h15v1H3v20H2z" />
      <path fill="currentColor" d="M5 6h12v11H5z" />
      <path fill="#172e47" d="M7 9h7v1H7zm0 3h5v1H7z" />
      <path fill="#ffe1a4" d="M6 21h1v3H6zm3 0h1v3H9zm3 0h1v3h-1zm3 0h1v3h-1z" />
    </svg>
  );
}
