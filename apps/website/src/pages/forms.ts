/** The quote form on the home page. */
import { REMINDER_OPT_OUT_LABEL, REMINDER_USE_NOTE } from '@handy-os/contracts';
import { escapeHtml } from '../html';

export const field = (label: string, input: string): string =>
  `<label class="field"><span>${escapeHtml(label)}</span>${input}</label>`;

/** Hidden from people; a bot that fills in every field fills this in, and the route drops the form. */
export const HONEYPOT =
  '<div aria-hidden="true" style="position:absolute;left:-10000px;top:auto;width:1px;height:1px;overflow:hidden"><label>Leave this empty<input type="text" name="hp" tabindex="-1" autocomplete="off"></label></div>';

/** The unticked box under the phone number: the forms script sends it as `noReminders`, ticked or not. */
export const REMINDER_OPT_OUT_BOX = `<label class="field" style="grid-auto-flow:column;justify-content:start;align-items:center;gap:10px;min-height:44px"><input type="checkbox" name="noReminders" style="width:20px;height:20px"><span>${escapeHtml(REMINDER_OPT_OUT_LABEL)}</span></label>`;

/** The quote form's note: the details are also used for the reminder the box above it can refuse. */
export const QUOTE_PRIVACY_NOTE = `<p class="form-note">${escapeHtml(REMINDER_USE_NOTE)} <a href="/privacy">Privacy</a></p>`;

/** The note on a form that never leads to a quote, so never to a reminder. */
export const PRIVACY_NOTE =
  '<p class="form-note">We use what you send only to reply and do the job. <a href="/privacy">Privacy</a></p>';

export function enquiryForm(): string {
  return `<form class="enquiry" id="quote" data-handy-form data-kind="enquiry" aria-label="Tell us about the job" novalidate>
<h2>Tell us about the job</h2>
${field('What needs doing?', '<textarea name="message" rows="4" maxlength="4000" required></textarea>')}
<div class="form-grid" style="align-items:start">
${field('Postcode', '<input name="postcode" autocomplete="postal-code" maxlength="12">')}
${field('Your name', '<input name="name" autocomplete="name" maxlength="120">')}
<div>
${field('Mobile number', '<input name="phone" type="tel" autocomplete="tel" maxlength="40">')}
${REMINDER_OPT_OUT_BOX}
</div>
${field('Email', '<input name="email" type="email" autocomplete="email" maxlength="254">')}
</div>
${HONEYPOT}
<button class="btn btn-amber" type="submit">Get my free quote</button>
<p data-status role="status" class="form-status"></p>
${QUOTE_PRIVACY_NOTE}
</form>`;
}
