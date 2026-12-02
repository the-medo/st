import alpenglow from './landscapes/alpenglow.webp';
import canopy from './landscapes/canopy.webp';
import dune from './landscapes/dune.webp';
import bluehour from './landscapes/bluehour.webp';

export const themes = [
  { id: 'alpenglow', label: 'Alpenglow', image: alpenglow, accent: '#ff9674', enclosure: '#382e2b' },
  { id: 'canopy', label: 'Canopy', image: canopy, accent: '#b2d9a2', enclosure: '#2c423b' },
  { id: 'dune', label: 'Dune', image: dune, accent: '#dc8f47', enclosure: '#604738' },
  { id: 'bluehour', label: 'Blue Hour', image: bluehour, accent: '#b1b8ff', enclosure: '#303750' }
] as const;

export type Theme = typeof themes[number];
export function findTheme(id?: string): Theme {
  return themes.find(theme => theme.id === id) ?? themes[0];
}
