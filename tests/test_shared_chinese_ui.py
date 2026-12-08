"""Both layouts use the same Chinese labels and locale-switch path."""
import os
from pathlib import Path
import re

import pytest

STATIC = Path(__file__).resolve().parents[1] / "static"


def function(filename, name):
    source = (STATIC / filename).read_text(encoding="utf-8")
    start = source.index(f"function {name}(")
    return source[start:source.index("\n}", start) + 2]


@pytest.mark.parametrize("width", [390, 1280])
def test_shared_ui_switches_between_chinese_and_english(width):
    playwright = pytest.importorskip("playwright.sync_api")
    markup = (STATIC / "index.html").read_text(encoding="utf-8")
    markup = re.sub(r"<script\b[^>]*>.*?</script>|<link\b[^>]*>", "", markup, flags=re.S)
    with playwright.sync_playwright() as pw:
        browser = pw.chromium.launch(channel=os.environ.get("PLAYWRIGHT_CHANNEL") or None,
                                     args=["--no-sandbox", "--disable-dev-shm-usage"])
        page = browser.new_page(viewport={"width": width, "height": 844}, locale="zh-CN")
        page.set_content(markup)
        page.add_script_tag(path=str(STATIC / "i18n.js"))
        page.add_script_tag(content="""
            const $=id=>document.getElementById(id);
            const S={session:null,busy:false};
            let _compressionPlaceholderSaved=null;
            function assistantDisplayName(){return '测试助手';}
            function _composerHasContent(){return false;}
        """ + function("ui.js", "_applyBusyComposerPlaceholder") + "\n" +
            function("ui.js", "_formatReasoningEffortLabel"))
        page.evaluate("setLocale('zh-CN'); applyLocaleToDOM()")
        assert page.locator("#msg").get_attribute("placeholder") == "给 测试助手 发消息…"
        assert page.locator('[data-theme-val="system"] span').text_content() == "跟随系统"
        assert page.locator('[data-effort="xhigh"]').text_content() == "极高"
        assert page.evaluate("_formatReasoningEffortLabel('xhigh')") == "极高"
        assert page.locator("#btnRegisterPasskey").text_content() == "添加通行密钥"
        assert page.locator("#workspacePanelHeading").text_content() == "工作区"
        assert page.locator("#btnWorkspacePanelToggle").get_attribute("aria-label") == "显示工作区面板"
        assert page.locator('.sidebar-nav [data-panel="tasks"]').get_attribute("data-label") == "任务"
        assert page.locator("#btnReload svg").count() == 1
        assert page.evaluate("t('provider_connected_models',3)") == "连接成功，可用模型：3 个。"
        assert page.evaluate("Object.keys(LOCALES.en).filter(key => !(key in LOCALES.zh))") == []
        page.evaluate("setLocale('en-US'); applyLocaleToDOM()")
        assert page.locator("#msg").get_attribute("placeholder") == "Message 测试助手…"
        assert page.locator('[data-theme-val="system"] span').text_content() == "System"
        assert page.locator('[data-effort="xhigh"]').text_content() == "Extra High"
        assert page.locator('.sidebar-nav [data-panel="tasks"]').get_attribute("data-label") == "Tasks"
        browser.close()
