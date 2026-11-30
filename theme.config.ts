// The single source of branding. Every color, font and name in the app (CSS and
// the 3D scene) comes from here; swap this object to rebrand the whole venue.

export const theme = {
  venueName: "The HomeSource Hall Arts Center",
  shortName: "HomeSource Hall",
  logoText: "HSH",
  tagline: "Three stages. One house. Every seat a story.",

  fonts: {
    // Optional stylesheet for web fonts; leave empty to use local fonts only.
    importUrl:
      "https://fonts.googleapis.com/css2?family=Fraunces:ital,opsz,wght@0,9..144,400..800;1,9..144,400..800&family=Outfit:wght@300..700&display=swap",
    display: "'Fraunces', 'Iowan Old Style', Georgia, serif",
    body: "'Outfit', ui-sans-serif, system-ui, sans-serif",
  },

  colors: {
    background: "#150e1f",
    surface: "#211731",
    surfaceRaised: "#2c2042",
    border: "#3d2e57",
    text: "#f7efe2",
    muted: "#b6a7c9",
    accent: "#f2b84b", // marquee gold
    accentText: "#1c1206",
    highlight: "#ff6f59", // coral
    danger: "#ff5c7a",
  },

  radius: "14px",

  scene: {
    background: "#120c1b",
    floor: "#1c1428",
    walls: "#241933",
    stage: "#6b3f2a",
    stageEdge: "#f2b84b",
    curtain: "#7a1630",
    riser: "#3b2c52",
    balcony: "#4d3a6b",
    seatAvailable: "#3fb8a5",
    seatSelected: "#ff6f59",
    seatMine: "#f2b84b",
    seatTaken: "#4a4159",
    seatHover: "#ffffff",
    light: "#ffe7c2",
  },
};

export type Theme = typeof theme;
export type SceneTheme = Theme["scene"];

/** CSS custom properties for :root, generated from the config. */
export function themeCss(t: Theme = theme): string {
  const vars: Record<string, string> = {
    "--font-display": t.fonts.display,
    "--font-body": t.fonts.body,
    "--radius": t.radius,
  };
  for (const [key, value] of Object.entries(t.colors)) {
    vars[`--color-${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`] = value;
  }
  for (const [key, value] of Object.entries(t.scene)) {
    vars[`--scene-${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`] = value;
  }
  return `:root{${Object.entries(vars).map(([k, v]) => `${k}:${v}`).join(";")}}`;
}
