/**
 * The Quoting specialist's old path, kept so its callers need not move. The lane is split by job in
 * `./quoting/` (WP5): the intake that turns a scoped thread into lines (`intake.ts`), the one
 * "is that everything?" (`job-list.ts`) and the quote agent that drafts time, materials, open
 * questions and Flex dates (`quote-agent.ts`).
 */
export * from './quoting/intake';
export * from './quoting/job-list';
