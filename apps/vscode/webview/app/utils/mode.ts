export const SIDEBAR = document.body.dataset.mode === 'sidebar';

export const BOARD = document.body.dataset.mode === 'board';

/** The ticket that this panel was opened for. The page starts with it selected. */
export const INITIAL_KEY = document.body.dataset.key || null;

export const SETTINGS = document.body.dataset.mode === 'settings';
