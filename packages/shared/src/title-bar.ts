// Both apps' windows have the same title bar, drawn by the page, which the system's own buttons
// lie over. These are the window options of Electron that place them.

/** The theme's `titlebar`: the height of the title bar the page draws, in pixels. */
const TITLE_BAR_HEIGHT = 52;
/** Where native macOS windows put the traffic lights, which centres them in the title bar. */
const TRAFFIC_LIGHT_INSET = 19;

/** On macOS, which draws the traffic lights over the page. */
export const MAC_TITLE_BAR = {
  titleBarStyle: 'hidden',
  // oxlint-disable-next-line id-length -- Electron's Point shape.
  trafficLightPosition: { x: TRAFFIC_LIGHT_INSET, y: TRAFFIC_LIGHT_INSET },
  visualEffectState: 'followWindow',
} as const;

/** On Windows, which draws its minimize, maximize and close buttons over the page. */
export const WINDOWS_TITLE_BAR = {
  titleBarOverlay: {
    // Clear, so the page's own title bar shows behind the buttons.
    color: '#00000000',
    height: TITLE_BAR_HEIGHT,
    // The theme's `label`.
    symbolColor: '#ffffffd9',
  },
  titleBarStyle: 'hidden',
} as const;
