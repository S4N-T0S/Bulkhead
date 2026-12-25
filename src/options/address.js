'use strict'
// Runs before the page is parsed. A fragment in this page's address is
// whatever opened the tab put there, and Firefox would scroll to the switch
// it names and give it the focus.
;(() => {
  const drop = () => {
    if (location.hash) history.replaceState(null, '', location.pathname + location.search)
  }
  drop()
  // on a page that is open already the fragment has moved the focus by now,
  // and whatever has it did not get it from the user
  window.addEventListener('hashchange', () => {
    drop()
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  })
})()
