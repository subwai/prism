import {
  folderAbove,
  pathToLookInside,
  splitIntoSteps,
  splitTypedPath,
} from '#components/folder-picker/typed-path';
import { describe, expect, test } from 'vitest';

describe('splitTypedPath', () => {
  test.each([
    { folder: null, name: '', typed: '' },
    { folder: null, name: 'D:', typed: 'D:' },
    { folder: '/', name: '', typed: '/' },
    { folder: '/', name: 'Us', typed: '/Us' },
    { folder: '/Photos/', name: '20', typed: '/Photos/20' },
    { folder: '/Photos/2024/', name: '', typed: '/Photos/2024/' },
    { folder: '/Photos/', name: String.raw`a\b`, typed: String.raw`/Photos/a\b` },
    { folder: 'D:\\', name: 'Ph', typed: String.raw`D:\Ph` },
    { folder: 'D:/', name: 'Ph', typed: 'D:/Ph' },
    { folder: '\\\\nas\\photos\\', name: '20', typed: String.raw`\\nas\photos\20` },
  ])('looks in $folder for "$name" when "$typed" is typed', ({ folder, name, typed }) => {
    expect(splitTypedPath(typed)).toEqual({ folder, name });
  });
});

describe('pathToLookInside', () => {
  test.each([
    { inside: '', path: '' },
    { inside: '/', path: '/' },
    { inside: '/Photos/', path: '/Photos' },
    { inside: 'D:\\', path: 'D:\\' },
    { inside: 'D:\\Photos\\', path: String.raw`D:\Photos` },
  ])('turns "$path" into "$inside"', ({ inside, path }) => {
    expect(pathToLookInside(path)).toBe(inside);
  });
});

describe('folderAbove', () => {
  test.each([
    { above: null, folder: '/' },
    { above: '/', folder: '/Photos/' },
    { above: '/Photos/', folder: '/Photos/2024/' },
    { above: null, folder: 'D:\\' },
    { above: 'D:\\', folder: 'D:\\Photos\\' },
  ])('goes from "$folder" up to $above', ({ above, folder }) => {
    expect(folderAbove(folder)).toBe(above);
  });
});

describe('splitIntoSteps', () => {
  test.each([
    { path: '/', steps: ['/'] },
    { path: '/Volumes/Photos', steps: ['/Volumes', '/Volumes/Photos'] },
    { path: 'D:\\', steps: ['D:\\'] },
    {
      path: String.raw`D:\Photos\2024`,
      steps: ['D:\\', String.raw`D:\Photos`, String.raw`D:\Photos\2024`],
    },
    {
      path: String.raw`\\nas\photos\2024`,
      steps: [String.raw`\\nas\photos`, String.raw`\\nas\photos\2024`],
    },
  ])('goes to "$path" by way of $steps', ({ path, steps }) => {
    expect(splitIntoSteps(path).map((step) => step.path)).toEqual(steps);
  });
});
