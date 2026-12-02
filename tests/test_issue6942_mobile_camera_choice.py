from pathlib import Path
import re


REPO = Path(__file__).resolve().parent.parent


def read(path: str) -> str:
    return (REPO / path).read_text(encoding="utf-8")


def test_attach_surfaces_route_through_existing_intake():
    html = read("static/index.html")
    boot = read("static/boot.js")
    # Inline panel lives inside the composer, directly below the textarea.
    panel_at = html.index('id="attachPanel"')
    assert panel_at > html.index('id="msg"')
    assert panel_at < html.index('id="composerChatReadOnlyNotice"')
    assert 'id="cameraFileInput" tabindex="-1" aria-hidden="true"' in html
    assert 'accept="image/*" capture="environment"' in html
    gallery = re.search(r"<input[^>]*id=\"galleryFileInput\"[^>]*>", html)
    assert gallery, "galleryFileInput not found"
    gallery_tag = gallery.group(0)
    assert 'accept="image/*"' in gallery_tag
    assert "multiple" in gallery_tag
    # Gallery must NOT set capture: the OS photo picker has to win.
    assert "capture" not in gallery_tag
    assert "function _shouldOfferCameraChoice" in boot
    assert "fine:matchMedia('(any-pointer:fine)')" in boot
    assert "addFiles(normalized)" in boot
    assert "$('cameraFileInput').onchange" in boot
    assert "$('galleryFileInput').onchange" in boot
    assert "$('fileInput').onchange" in boot
    # Three independent routes, all reusing the pre-existing intake helpers.
    assert "if(choice==='camera')_openAttachInput($('cameraFileInput'))" in boot
    assert "else if(choice==='gallery')_openAttachInput($('galleryFileInput'))" in boot
    assert "else if(choice==='files')_openAttachInput($('fileInput'))" in boot
    assert "function _attachUsesInlinePanel" in boot


def test_camera_reselection_is_collision_safe_without_changing_global_dedupe():
    boot = read("static/boot.js")
    ui = read("static/ui.js")
    camera = boot[boot.index("function _cameraFileWithUniqueName"):boot.index("$('btnAttach').onclick")]

    assert "new File([file],name" in camera
    assert "(${index++})" in camera
    assert "S.pendingFiles" in camera
    # Global dedupe is master's #8204 identity check (same original name, size and mtime), which this PR must not
    # change; the old name-only `.find(p=>p.name===f.name)` it used to pin was replaced by #8204.
    assert "S.pendingFiles.some(p=>_pendingFileOrigName(p)===f.name&&p.size===f.size&&p.lastModified===f.lastModified)" in ui
    assert "pendingFiles.push" not in camera
    assert "fetch(" not in camera


def test_attach_surfaces_accessibility_layout_and_locale_parity():
    html = read("static/index.html")
    css = read("static/style.css")
    i18n = read("static/i18n.js")
    boot = read("static/boot.js")

    assert 'role="menu"' in html
    # 3 inline-panel entries + 3 compact-popup entries.
    assert html.count('role="menuitem" tabindex="-1"') == 6
    assert 'aria-hidden="true" inert' in html
    assert "aria-expanded" in boot and "aria-hidden" in boot
    assert "min-height:44px" in css
    assert ".attach-choice-popup[hidden]{display:none;}" in css
    assert ".attach-choice-popup button:focus-visible{background:var(--hover-bg);outline:2px solid var(--accent);outline-offset:1px;}" in css
    assert ".composer-left{display:flex" in css and "overflow-y:hidden" in css
    # Circular plus control + inline panel geometry/animation.
    assert ".icon-btn.attach-plus-btn{border-radius:999px;border:1px solid var(--border);" in css
    assert ".attach-plus-btn.attach-open svg{transform:rotate(45deg);}" in css
    assert ".attach-panel{display:grid;grid-template-rows:0fr" in css
    assert ".attach-panel.open{grid-template-rows:1fr" in css
    # Cover-mode geometry stays scoped to installed shells (see test_mobile_layout);
    # the composer still clears any inset the platform reports.
    assert "viewport-fit=cover" not in html
    # Mobile bottom safe area must not stack with the keyboard inset.
    assert "max(var(--keyboard-bottom-inset, 0px), env(safe-area-inset-bottom, 0px))" in css
    left_start = html.index('class="composer-left"')
    assert 'id="attachChoicePopup"' not in html[left_start:html.index('</div>', left_start)]
    assert "composer_attach_options" in i18n

    locales = re.findall(r"^  (?:\"|')?([A-Za-z][A-Za-z0-9-]*)(?:\"|')?: \{", i18n, re.MULTILINE)
    assert len(locales) == 15
    for key in ("composer_attach_options", "composer_attach_photo", "composer_attach_gallery", "composer_attach_files"):
        assert len(re.findall(rf"^    {key}:", i18n, re.MULTILINE)) == len(locales)


def test_attach_button_toggles_inline_panel_on_touch_and_popup_on_desktop():
    boot = read("static/boot.js")
    attach = boot[boot.index("$('btnAttach').onclick=e=>"):boot.index("$('attachChoicePopup')?.addEventListener('focusout'")]

    assert "preventDefault" in attach
    assert "if(_attachUsesInlinePanel())_setAttachPanelOpen(!_attachPanelOpen,true);" in attach
    assert "else _setAttachChoiceOpen(!_attachChoiceOpen,true);" in attach
    assert "getUserMedia" not in attach
    assert 'id="btnAttach"' in read("static/index.html")
    assert '.attach-choice-popup{position:absolute;left:8px' in read("static/style.css")


def test_attach_dismissal_has_one_owner_across_lifecycle_boundaries():
    boot = read("static/boot.js")
    panels = read("static/panels.js")

    assert "window._dismissAttachMenus=_dismissAttachMenus" in boot
    assert "window._dismissAttachChoice=_dismissAttachChoice" in boot
    capability = boot[boot.index("function _handleAttachChoiceCapabilityChange"):boot.index("function _openAttachInput")]
    assert "_dismissAttachMenus(restoreFocus)" in capability
    visibility = boot[boot.index("function _applyComposerFooterVisibilitySettings"):boot.index("window._applyComposerFooterVisibilitySettings")]
    assert "hidden.hide_composer_attach" in visibility
    assert "_dismissAttachMenus()" in visibility
    switch = panels[panels.index("async function switchPanel"):panels.index("async function switchPanel") + 2400]
    assert "prevPanel === 'chat'" in switch
    assert "_dismissAttachMenus()" in switch

def test_attach_button_moves_next_to_send_on_phones():
    boot = read("static/boot.js")

    assert "function _syncComposerAttachPlacement" in boot
    assert "matchMedia('(max-width:640px)')" in boot
    assert "right.insertBefore(attach,send&&send.parentElement===right?send:null);" in boot
    # Desktop returns it to the left footer group, ahead of saved prompts.
    assert "left.insertBefore(attach,saved&&saved.parentElement===left?saved:left.firstChild);" in boot
    # Reorder passes group by current parent, so placement is re-asserted there.
    order = boot[boot.index("function _applyComposerControlOrder(order)"):boot.index("window._applyComposerControlOrder=")]
    assert "_syncComposerAttachPlacement()" in order
