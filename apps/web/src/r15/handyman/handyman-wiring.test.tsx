// @vitest-environment jsdom
// Intent: HAO-1755 wire-handyman. Every state of Today, HandyCam and the payer's page draws the same
// screen after the previews read through the screen contract as it did when they held their own
// values. The golden files were rendered from the previews before the switch.
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { moments as cam } from './HandyCamScreen.preview';
import { HandyCamScreen } from './HandyCamScreen';
import { moments as payer } from './PayerApprovalPage.preview';
import { PayerApprovalPage } from './PayerApprovalPage';
import { moments as today } from './TodayScreen.preview';
import { TodayScreen } from './TodayScreen';

afterEach(cleanup);

const golden = (name: string) => `./__golden__/${name}.golden`;

describe('the handyman screens read through the screen contract', () => {
  it.each(today.map((m) => [m.id, m] as const))('Today %s draws as before', async (id, m) => {
    await expect(render(<TodayScreen {...m.props} />).container.innerHTML).toMatchFileSnapshot(
      golden(`today-${id}`),
    );
  });
  it.each(cam.map((m) => [m.id, m] as const))('HandyCam %s draws as before', async (id, m) => {
    await expect(render(<HandyCamScreen {...m.props} />).container.innerHTML).toMatchFileSnapshot(
      golden(`handycam-${id}`),
    );
  });
  it.each(payer.map((m) => [m.id, m] as const))('the payer page %s draws as before', async (id, m) => {
    await expect(render(<PayerApprovalPage {...m.props} />).container.innerHTML).toMatchFileSnapshot(
      golden(`payer-${id}`),
    );
  });
});
