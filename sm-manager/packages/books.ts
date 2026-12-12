export interface Place {
  seconds: number;
  updated: number;
  finished: boolean;
}
export interface Title {
  id: string;
  title: string;
  author: string;
  narrator: string;
  series: string;
  duration: number;
  added: number;
  place: Place;
}
export interface Book extends Title {
  chapters: { title: string; start: number; end: number }[];
  tracks: { file: string; start: number; duration: number }[];
  bookmarks: { time: number; title: string }[];
}
export function samePlace(a: Place, b: Place) {
  return a.updated === b.updated && a.seconds === b.seconds && a.finished === b.finished;
}
