import { renderPageLines } from '../../../src/mc/page-render.js';

/**
 * Every programme's own view, one after the other in the page's order: where goals, their sessions and
 * their pull requests are drawn. A programme's name opens its view from the first page.
 */
export const programmeViews = (data, options = {}) => (data.programmes?.programmes || [])
  .flatMap((group) => renderPageLines(data, { ...options, view: { kind: 'programme', name: group.programme } }));
