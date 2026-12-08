use super::*;

const PNG: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR";

#[test]
fn rejects_viewport_heights_in_stylesheets_and_style_attributes() {
    let rejected = [
        ("<style>.a{height:100vh}</style>", "100vh"),
        (r#"<div style="min-height: 50dvh">x</div>"#, "50dvh"),
        ("<div style='height:calc(.5svh + 2px)'>", ".5svh"),
        ("<div style=height:12.5lvh>", "12.5lvh"),
        (r#"<script>el.innerHTML = '<p style="height:10VH">'</script>"#, "10VH"),
        ("<STYLE media=screen>.a{height:3vh", "3vh"),
    ];
    for (html, found) in rejected {
        let err = reject_viewport_height(html).unwrap_err();
        assert!(err.contains(&format!("({found})")) && err.contains("fixed pixel heights"), "{html}: {err}");
    }
    let allowed = [
        "<style>.a{background:url(data:image/png;base64,AAA1vhBB+1vh/2vh.3vh)}</style>",
        "<!-- <style>.a{height:100vh}</style> --><style>.a{height:10px}</style>",
        "<style>.a{width:10vw;--x:1vh-ish;animation:a1vh 1s}</style>",
        "<script>const h = '100vh'</script><p>100vh</p>",
        r#"<div data-style="height:100vh">"#,
    ];
    for html in allowed {
        assert_eq!(reject_viewport_height(html), Ok(()), "{html}");
    }
}

#[test]
fn inlines_local_images_by_their_bytes() {
    let dir = tempfile::tempdir().unwrap();
    let file = |name: &str, bytes: &[u8]| {
        let path = dir.path().join(name);
        std::fs::write(&path, bytes).unwrap();
        path.to_string_lossy().to_string()
    };
    let png = file("chart.png", PNG);
    let svg = file(
        "logo.SVG",
        b"\xef\xbb\xbf<?xml version=\"1.0\"?>\n<!-- c --><!DOCTYPE svg [<!ENTITY a \">\">]><svg xmlns=\"x\"/>",
    );
    let secret = file("key.png", b"SECRET=1");
    let missing = dir.path().join("gone.png").to_string_lossy().to_string();
    let html = format!(
        r#"<img src="{png}"><i style="background:url( {svg} )"></i><img src='{secret}'><img src=`{missing}`><img src="//cdn.example.com/a.png"><img src="{png}">"#
    );

    let (out, missing_paths) = inline_local_images(&html).unwrap();
    let b64 = |b: &[u8]| base64::engine::general_purpose::STANDARD.encode(b);
    assert_eq!(out.matches(&format!("data:image/png;base64,{}", b64(PNG))).count(), 2);
    assert!(out.contains("url( data:image/svg+xml;base64,"), "{out}");
    assert!(out.contains(&format!("'{secret}'")) && !out.contains(&b64(b"SECRET=1")));
    assert!(out.contains("//cdn.example.com/a.png"));
    assert_eq!(missing_paths, vec![secret, missing]);

    let big = file("big.png", &[PNG, &vec![0; MAX_IMAGE_BYTES]].concat());
    let err = inline_local_images(&format!(r#"<img src="{big}">"#)).unwrap_err();
    assert!(err.contains("each local image must be at most 10.0 MiB"), "{err}");
    assert_eq!(inline_local_images("<p>no images</p>").unwrap(), ("<p>no images</p>".into(), vec![]));
}

#[test]
fn finds_windows_paths_and_skips_unterminated_references() {
    let html = r#"a "C:\\img\\a.png" url(D:/b.jpeg) "/x.png
" url(/c.gif x) "/d.txt""#;
    let spans: Vec<&str> = find_local_images(html).into_iter().map(|(s, e)| &html[s..e]).collect();
    assert_eq!(spans, vec![r"C:\\img\\a.png", "D:/b.jpeg"]);
    assert_eq!(file_path_for(r"C:\\img\\a.png"), PathBuf::from(r"C:\img\a.png"));
}

#[test]
fn injects_the_theme_sheet_at_the_start_of_the_head() {
    let style = &PREVIEW_STYLES.dark;
    assert!(style.starts_with(r#"<style id="gg-theme">"#) && style.contains("color-scheme:dark"));
    let metas = r#"<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">"#;
    let cases = [
        (
            "<!-- <head> --><script>'<head>'</script><HEAD lang=x><title>t</title></HEAD>",
            format!("<!-- <head> --><script>'<head>'</script><HEAD lang=x>{metas}{style}<title>t</title></HEAD>"),
        ),
        (
            r#"<html lang="zh"><body>x</body></html>"#,
            format!(r#"<html lang="zh"><head>{metas}{style}</head><body>x</body></html>"#),
        ),
        ("<!DOCTYPE html><p>x</p>", format!("<!DOCTYPE html><head>{metas}{style}</head><p>x</p>")),
        ("<p>x</p>", format!("<!doctype html><head>{metas}{style}</head><p>x</p>")),
        (
            r#"<head><meta charset=utf-8><meta name='viewport' content='width=400'></head>"#,
            format!(r#"<head>{style}<meta charset=utf-8><meta name='viewport' content='width=400'></head>"#),
        ),
    ];
    for (html, expected) in cases {
        assert_eq!(inject_preview_style(html, Appearance::Dark), expected, "{html}");
    }
    assert!(inject_preview_style("<p>", Appearance::Light).contains("color-scheme:light"));
}

#[test]
fn reads_console_messages_from_cdp_events() {
    let call = json!({ "type": "warning", "args": [{ "type": "string", "value": "a" }, { "type": "number", "value": 2, "description": "2" }, { "type": "undefined" }] });
    assert_eq!(
        console_message("Runtime.consoleAPICalled", &call),
        Some(ConsoleMessage { level: "warning", text: "a 2 undefined".into() })
    );
    let thrown = json!({ "exceptionDetails": { "text": "Uncaught", "exception": { "type": "object", "description": "Error: boom" } } });
    assert_eq!(console_message("Runtime.exceptionThrown", &thrown).unwrap().text, "Error: boom");
    let log = json!({ "entry": { "level": "error", "text": "404", "url": "http://x/a.png" } });
    assert_eq!(console_message("Log.entryAdded", &log).unwrap().text, "404 http://x/a.png");
    assert_eq!(console_message("Log.entryAdded", &json!({ "entry": { "level": "info", "text": "x" } })), None);
    let favicon = json!({ "entry": { "level": "error", "text": "Failed to load resource", "url": FAVICON_URL } });
    assert_eq!(console_message("Log.entryAdded", &favicon), None);
}

fn chrome() -> bool {
    let found = crate::snapshot::browser().is_some();
    if !found {
        eprintln!("skipped: no Chrome-family browser on this machine (set GONGGONG_BROWSER)");
    }
    found
}

#[tokio::test(flavor = "multi_thread")]
async fn previews_and_measures_a_page_with_the_machine_browser() {
    if !chrome() {
        return;
    }
    let html = r#"<!doctype html><html><body><div style="height:600px;background:var(--accent)"></div>
            <script>console.error("boom"); for (let i = 0; i < 25; i++) console.log("line", i)</script></body></html>"#;
    let shot = preview(html.into(), Some(400), Appearance::Dark).await.unwrap();
    let png = base64::engine::general_purpose::STANDARD.decode(&shot.png).unwrap();
    assert!(png.starts_with(b"\x89PNG"));
    assert_eq!((shot.width, shot.content_height, shot.captured_height), (400, 600, 600));
    assert_eq!(shot.console_messages[0], ConsoleMessage { level: "error", text: "boom".into() });
    assert_eq!(shot.console_messages.len(), MAX_CONSOLE_MESSAGES + 1, "{:?}", shot.console_messages);
    assert_eq!(shot.console_messages[20].text, "6 more console messages were omitted.");
    assert!(shot.missing_images.is_empty());

    let err = preview("<style>main{height:100vh}</style>".into(), None, Appearance::Light).await.unwrap_err();
    assert!(err.contains("(100vh)"), "{err}");

    let missing =
        preview(r#"<p>x</p><img src="/nowhere/gone.png">"#.into(), Some(10), Appearance::Light).await.unwrap();
    assert_eq!((missing.width, missing.missing_images), (MIN_WIDTH, vec!["/nowhere/gone.png".to_string()]));

    let wraps = r#"<div style="width:1000px;height:50px"></div><p style="margin:0;line-height:20px">"#.to_string()
        + &"word ".repeat(200)
        + "</p>";
    // CI runs tests in parallel under load, where 6s can be tight for launching Chrome and measuring 9 widths.
    let heights = heights_within(&wraps, Duration::from_secs(30)).await.unwrap();
    assert_eq!(heights.iter().map(|h| h.0).collect::<Vec<_>>(), MEASURE_WIDTHS);
    assert!(heights.windows(2).all(|w| w[0].1 >= w[1].1), "{heights:?}");
    assert!(heights[0].1 > heights[8].1, "{heights:?}");
}
