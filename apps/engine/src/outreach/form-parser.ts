import { load } from 'cheerio';
import { assertPublicHttpsUrl } from '../common/safe-url';

export type FormParseResult =
  | { kind: 'ready'; action: string; fields: URLSearchParams }
  | { kind: 'needs_staff'; reason: string };

function sameBrandHost(host: string, websiteHost: string): boolean {
  const clean = (value: string) => value.toLowerCase().replace(/^www\./, '');
  const left = clean(host);
  const right = clean(websiteHost);
  return left === right || left.endsWith(`.${right}`) || right.endsWith(`.${left}`);
}

function matches(name: string, pattern: RegExp): boolean {
  return pattern.test(name.toLowerCase().replace(/[-_]/g, ''));
}

export function parsePublicForm(input: {
  html: string;
  pageUrl: string;
  brandUrl: string;
  fromName: string;
  replyAddress: string;
  message: string;
}): FormParseResult {
  if (/captcha|recaptcha|hcaptcha|cf-turnstile|turnstile/i.test(input.html)) {
    return { kind: 'needs_staff', reason: 'captcha_detected' };
  }

  let page: URL;
  let brand: URL;
  try {
    page = assertPublicHttpsUrl(input.pageUrl, 'contact form URL');
    brand = assertPublicHttpsUrl(input.brandUrl, 'brand website');
  } catch {
    return { kind: 'needs_staff', reason: 'invalid_form_or_brand_url' };
  }
  if (!sameBrandHost(page.hostname, brand.hostname)) return { kind: 'needs_staff', reason: 'form_host_differs_from_brand' };

  const $ = load(input.html);
  const forms = $('form').toArray().filter((form) =>
    $(form).find('textarea, input').toArray().some((field) => matches($(field).attr('name') ?? '', /message|comment|inquiry|enquiry|body/)),
  );
  if (forms.length !== 1) return { kind: 'needs_staff', reason: forms.length ? 'multiple_message_forms' : 'message_form_not_found' };

  const form = $(forms[0]);
  const actionRaw = form.attr('action') || page.toString();
  let action: URL;
  try {
    action = assertPublicHttpsUrl(new URL(actionRaw, page).toString(), 'form action');
  } catch {
    return { kind: 'needs_staff', reason: 'invalid_form_action' };
  }
  if (action.hostname.toLowerCase().replace(/^www\./, '') !== page.hostname.toLowerCase().replace(/^www\./, '')) {
    return { kind: 'needs_staff', reason: 'external_form_action' };
  }
  if ((form.attr('method') ?? 'get').toLowerCase() !== 'post') return { kind: 'needs_staff', reason: 'form_method_not_post' };
  if ((form.attr('enctype') ?? '').toLowerCase().includes('multipart')) return { kind: 'needs_staff', reason: 'multipart_form' };
  if (form.find('input[type="password"]').length || /\/(login|signin|sign-in|account)(\/|$)/i.test(action.pathname)) {
    return { kind: 'needs_staff', reason: 'login_required' };
  }

  const fields = new URLSearchParams();
  let messageFields = 0;
  let unsafeRequiredField = false;

  form.find('input, textarea, select').each((_, node) => {
    const element = $(node);
    const name = element.attr('name');
    if (!name || element.attr('disabled') !== undefined) return;
    const type = (element.attr('type') ?? (node.tagName === 'textarea' ? 'textarea' : node.tagName)).toLowerCase();
    const required = element.attr('required') !== undefined;
    const normalized = name.toLowerCase().replace(/[-_]/g, '');

    if (node.tagName === 'textarea' || matches(normalized, /message|comment|inquiry|enquiry|body/)) {
      fields.append(name, input.message);
      messageFields++;
      return;
    }

    if (type === 'hidden') {
      fields.append(name, element.attr('value') ?? '');
      return;
    }

    if (type === 'submit' || type === 'button' || type === 'reset') return;
    if (type === 'checkbox' || type === 'radio' || type === 'file') {
      if (required) unsafeRequiredField = true;
      return;
    }

    if (node.tagName === 'select') {
      const selected = element.find('option[selected]').first().attr('value');
      if (selected) fields.append(name, selected);
      else if (required) unsafeRequiredField = true;
      return;
    }

    if (matches(normalized, /email|emailaddress/)) fields.append(name, input.replyAddress);
    else if (matches(normalized, /fullname|yourname|contactname|^name$/)) fields.append(name, input.fromName);
    else if (matches(normalized, /company|organization|business/)) fields.append(name, 'CloutLabs');
    else if (matches(normalized, /subject|topic/)) fields.append(name, 'Creator partnership inquiry');
    else if (required) unsafeRequiredField = true;
  });

  if (messageFields !== 1) return { kind: 'needs_staff', reason: 'ambiguous_message_field' };
  if (unsafeRequiredField) return { kind: 'needs_staff', reason: 'unsupported_required_field' };
  return { kind: 'ready', action: action.toString(), fields };
}
