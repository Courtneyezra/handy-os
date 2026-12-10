/**
 * Which noted emergencies get a night make-safe visit: the captain's answer on the review of
 * HAO-768 (a falling ceiling or wall is sent to), the plan's "a gas smell never gets a handyman
 * sent", and 999 first for someone hurt.
 */
import { describe, expect, it } from 'vitest';
import { kindsGetAVisit } from './night-make-safe';

describe('the emergencies a night visit goes to', () => {
  it('sends a handyman for a falling ceiling or wall, and for water or sparking', () => {
    expect(kindsGetAVisit(['structural'])).toBe(true);
    expect(kindsGetAVisit(['water'])).toBe(true);
    expect(kindsGetAVisit(['electrical'])).toBe(true);
  });

  it('sends nobody when someone is hurt and nothing else is noted, so 999 comes first', () => {
    expect(kindsGetAVisit(['injury'])).toBe(false);
  });

  it('still sends a handyman for a leak noted beside someone hurt', () => {
    expect(kindsGetAVisit(['water', 'injury'])).toBe(true);
    expect(kindsGetAVisit(['injury', 'structural'])).toBe(true);
  });

  it('never sends one for gas or carbon monoxide, whatever else is noted', () => {
    expect(kindsGetAVisit(['gas'])).toBe(false);
    expect(kindsGetAVisit(['water', 'gas'])).toBe(false);
    expect(kindsGetAVisit(['structural', 'carbon_monoxide'])).toBe(false);
  });

  it('sends nobody when the desk named no kind', () => {
    expect(kindsGetAVisit([])).toBe(false);
  });
});
