import type { ReplyLabel } from './types';

const UNSUB = /\b(unsubscribe|remove me|stop (emailing|sending|contacting)|do not (email|contact)|don't (email|contact)|opt[- ]?out|take me off)\b/i;
const AUTO_SUBJECT = /^(auto(matic)?[ -]?(reply|response)|out of (the )?office|ooo\b|away from|automatic reply|delivery status)/i;
const AUTO_BODY = /\b(this is an automated (message|response|email)|do not reply to this (email|message)|i am (currently )?(out of (the )?office|away)|i will be (back|out of the office))\b/i;
const NOT_NOW = /\b(not interested|no thanks|no,? thank you|not (right )?now|maybe later|not at the moment|no budget|not (hiring|looking)|we (don't|do not) (need|work with))\b/i;
const INTERESTED = /\b(interested|sounds (good|great|interesting)|yes,? please|please (introduce|connect)|(send|share) (me )?(her|his|their|the) (details|portfolio|rates|profile)|let'?s (talk|chat|connect)|would (like|love) to (work|hire|know more|talk|chat)|can you connect)\b/i;
const QUESTION = /\b(how much|what (are|is) (her|his|their|your) (rate|price|fee|cost)|rates?|pricing|availability|available (on|for|from)|turnaround)\b|\?/i;

/** Opt-outs are caught by rules first. Never rely on the AI alone for them. */
export const looksLikeUnsubscribe = (text: string): boolean => UNSUB.test(String(text));

/** Rules are sure about most replies; the rest go to the AI (or stay "other"). */
export function sortOutreachReply(subject: string, text: string): ReplyLabel | null {
  const body = String(text).slice(0, 4000);
  if (UNSUB.test(subject) || UNSUB.test(body)) return 'unsubscribe';
  if (AUTO_SUBJECT.test(subject) || AUTO_BODY.test(body)) return 'out_of_office';
  if (NOT_NOW.test(body)) return 'not_now';
  if (INTERESTED.test(body)) return 'interested';
  if (QUESTION.test(body)) return 'question';
  return null;
}
