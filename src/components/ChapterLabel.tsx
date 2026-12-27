// Small cartridge labels for the chapter shelf. Each drawing uses a 28 × 16 pixel grid.
const inks = ["#64f4d8", "#ffbb7d", "#88bdff", "#caacff", "#ff97c4", "#b9e58e"];
const chapters: Record<string, [ink: number, picture: string, light?: string]> = {
  "/": [0, "M4 7h3V5h3V3h3V1h3v2h3v2h3v2h2v2h-4v6H8V9H4Z", "M12 10h4v5h-4Z"],
  "/daily": [1, "M3 11h3V8h3V5h3V3h5v2h3v3h3v3h2v1H3ZM8 14h12v1H8Z", "M11 6h6v1h-6ZM1 12h26v1H1Z"],
  "/deck": [2, "M6 3h17v12H6ZM8 1h2v4H8ZM18 1h2v4h-2Z", "M7 6h15v2H7ZM9 10h3v2H9ZM15 10h3v2h-3Z"],
  "/agents": [2, "M13 1h3v4h5v2h2v7H6V7h2V5h5ZM3 8h2v4H3ZM24 8h2v4h-2Z", "M9 8h3v3H9ZM17 8h3v3h-3ZM12 12h5v1h-5Z"],
  "/automations": [1, "M13 1h7v2h-3v2h-2v2h5v2h-3v2h-3v2h-3v2H8v-2h2v-3h2V9H7V7h2V5h2V3h2Z", "M10 7h5v1h-5ZM7 14h3v1H7Z"],
  "/skills": [5, "M12 2h4v2h2v3h5v3h-5v2h-2v3h-4v-3h-2v-2H5V7h5V4h2Z", "M12 7h4v3h-4ZM22 2h2v3h-2ZM5 13h2v2H5Z"],
  "/goals": [1, "M3 15v-2h3v-3h2V8h3V5h2V1h8v4h-6v3h3v2h3v3h3v2Z", "M12 7h4v2h2v2h-3V9h-2v2H9V9h3Z"],
  "/missions": [0, "M4 7h4v2h2v2h2V9h2V7h2V5h2V3h2V1h4v4h-2v2h-2v2h-2v2h-2v2h-2v2H9v-2H7v-2H4Z"],
  "/map": [3, "M3 2h6v6H3ZM19 1h5v5h-5ZM12 10h6v5h-6Z", "M9 4h10v1H9ZM6 8h1v2h3v2h2v1H9v-2H6ZM21 6h1v4h-2v2h-2v-1h1V9h2Z"],
  "/projects": [1, "M4 3h8v2h12v10H4Z", "M5 7h18v2H5ZM12 10h4v2h-4Z"],
  "/patchrook": [3, "M7 1h3v3h2V1h4v3h2V1h3v5h-2v2h-1v4h2v2h2v2H6v-2h2v-2h2V8H9V6H7Z", "M9 5h10v1H9ZM12 8h2v3h-2ZM9 13h10v1H9Z"],
  "/ask": [0, "M5 2h18v10h-9v2h-3v2H8v-4H5Z", "M8 6h2v2H8ZM13 6h2v2h-2ZM18 6h2v2h-2Z"],
  "/search": [2, "M8 1h8v2h2v7h-2v2H8v-2H6V3h2ZM17 9h3v2h2v2h2v2h-4v-2h-2Z", "M9 3h5v2h-3v2H9Z"],
  "/documents": [0, "M3 3h8v1h2v10h-2v-1H3ZM15 4h2V3h8v10h-8v1h-2Z", "M5 6h6v1H5ZM5 9h6v1H5ZM17 6h6v1h-6ZM17 9h6v1h-6Z"],
  "/bookmarks": [4, "M8 1h12v14h-2v-2h-2v-2h-4v2h-2v2H8Z", "M10 3h8v2h-8Z"],
  "/schedule": [3, "M5 4h18v10H5ZM8 1h2v4H8ZM18 1h2v4h-2Z", "M7 6h14v1H7ZM8 9h2v2H8ZM13 9h2v2h-2ZM18 9h2v2h-2Z"],
  "/highlights": [4, "M4 2h20v12H4Z", "M11 4v8h3v-1h2V9h3V7h-3V5h-2V4ZM6 3h2v2H6ZM6 11h2v2H6ZM20 3h2v2h-2ZM20 11h2v2h-2Z"],
  "/screenshots": [1, "M4 5h6V3h8v2h6v10H4Z", "M11 7h6v1h1v4h-1v1h-6v-1h-1V8h1ZM20 6h2v2h-2Z"],
  "/usage": [0, "M5 9h4v6H5ZM12 5h4v10h-4ZM19 1h4v14h-4Z", "M5 9h4v2H5ZM12 5h4v2h-4ZM19 1h4v2h-4Z"],
  "/monitor": [2, "M2 8h5V5h3v3h2v3h2V6h2V2h3v4h2v2h5v2h-7V8h-2v3h-1v3h-5v-3H9V9H8v1H2Z"],
  "/cleanup": [1, "M8 5h13v10H8ZM6 2h17v2H6ZM11 1h7v1h-7Z", "M11 7h2v6h-2ZM16 7h2v6h-2Z"],
  "/roadmap": [5, "M5 2h3v12H5ZM8 2h8v2h8v8h-8v-2H8Z", "M10 4h3v3h-3ZM13 7h3v3h-3ZM16 4h3v3h-3ZM19 7h3v3h-3Z"],
  "/settings": [3, "M6 3h16v2H6ZM6 8h16v2H6ZM6 13h16v2H6Z", "M9 2h4v4H9ZM16 7h4v4h-4ZM11 12h4v4h-4Z"],
};

export function ChapterLabel({ page }: { page: string }) {
  const [ink, icon, shine] = chapters[page] ?? chapters["/documents"];
  return (
    <svg className="chapter-label" viewBox="0 0 50 42" fill="none" aria-hidden="true" color={inks[ink]}>
      <path d="M2 6 9 2h39v33l-7 5H2Z" fill="#152f4d" stroke="currentColor" />
      <path d="M2 6h39l7-4H9Z" fill="currentColor" opacity=".6" />
      <path d="M41 6v34M6 9h31M6 11h31" stroke="currentColor" opacity=".65" />
      <rect x="5" y="14" width="33" height="20" fill="#07182e" stroke="currentColor" rx="2" />
      <g transform="translate(7 16)" shapeRendering="crispEdges">
        <path d="M0 3h2v1H0ZM25 0h1v2h-1ZM2 14h1v1H2ZM27 10h1v2h-1Z" fill="#99c6eb" />
        <path d={icon} fill="currentColor" />
        {shine && <path d={shine} fill="#fff8de" />}
      </g>
      <path d="M11 38h21" stroke="#fed38d" strokeDasharray="3 1" strokeWidth="3" />
    </svg>
  );
}
