/** The quote form on the home page. */
import { escapeHtml } from '../html';

export const field = (label: string, input: string): string =>
  `<label class="field"><span>${escapeHtml(label)}</span>${input}</label>`;

/** Hidden from people; a bot that fills in every field fills this in, and the route drops the form. */
export const HONEYPOT =
  '<div aria-hidden="true" style="position:absolute;left:-10000px;top:auto;width:1px;height:1px;overflow:hidden"><label>Leave this empty<input type="text" name="hp" tabindex="-1" autocomplete="off"></label></div>';

export const PRIVACY_NOTE =
  '<p class="form-note">We use what you send only to reply and do the job. <a href="/privacy">Privacy</a></p>';

export function enquiryForm(): string {
  return `<form class="enquiry" id="quote" data-handy-form data-kind="enquiry" aria-label="Tell us about the job" novalidate>
<h2>Tell us about the job</h2>
${field('What needs doing?', '<textarea name="message" rows="4" maxlength="4000" required></textarea>')}
<div class="form-grid">
${field('Postcode', '<input name="postcode" autocomplete="postal-code" maxlength="12">')}
${field('Your name', '<input name="name" autocomplete="name" maxlength="120">')}
${field('Mobile number', '<input name="phone" type="tel" autocomplete="tel" maxlength="40">')}
${field('Email', '<input name="email" type="email" autocomplete="email" maxlength="254">')}
</div>
${HONEYPOT}
<button class="btn btn-amber" type="submit">Get my free quote</button>
<p data-status role="status" class="form-status"></p>
${PRIVACY_NOTE}
</form>`;
}
