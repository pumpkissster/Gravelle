// The public reader must not import the account or settings application.
import { mountSwitch } from './toggles';
import { mountTextField } from './text-fields';
import { createActionButton, mountActionButtons } from './action-buttons';

mountActionButtons(document);
for (const input of document.querySelectorAll('#share-cover-alone, #share-spread-offset')) mountSwitch(input);
window.GravelleShareButtons = { createActionButton };
const password = document.getElementById('share-password');
if (password) mountTextField(password);
const pageNumber = document.getElementById('share-page-number');
if (pageNumber) mountTextField(pageNumber);
