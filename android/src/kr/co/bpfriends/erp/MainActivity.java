package kr.co.bpfriends.erp;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.location.Location;
import android.location.LocationManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.print.PrintAttributes;
import android.print.PrintManager;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.DownloadListener;
import android.webkit.GeolocationPermissions;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;

/**
 * BP프렌즈 ERP 직원용 앱. 휴대폰용 ERP 화면(www/assets/js/mobile.js)을 앱 안에서 엽니다.
 * 화면과 기능은 서버에 있으므로 ERP 를 고치면 앱을 다시 설치하지 않아도 바뀝니다.
 *
 * 화면이 앱에 부탁하는 일은 bperp:// 주소로만 받습니다 (ERP 화면에서 온 것만).
 *   share?text=  카톡으로 보내기    mock  가짜 위치인지    file  받은 파일 저장    print  인쇄
 */
public class MainActivity extends Activity {
    private static final String HOST = "erp.bpfriends.co.kr";
    private static final String START = "https://" + HOST + "/erp/";
    private static final int REQ_LOCATION = 1, REQ_FILE = 2;

    private WebView web;
    private ValueCallback<Uri[]> fileCallback;
    private Uri photo;
    private GeolocationPermissions.Callback geoCallback;
    private String geoOrigin;
    private boolean printing;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        open(state);
    }

    private void open(Bundle state) {
        web = new WebView(this);
        setContentView(web);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setGeolocationEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setTextZoom(Math.min(s.getTextZoom(), 115)); // 글자를 아주 크게 쓰는 휴대폰에서 화면이 깨지지 않게
        s.setUserAgentString(s.getUserAgentString() + " BPERP-Android/1");
        web.setWebViewClient(new Pages());
        web.setWebChromeClient(new Chrome());
        web.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String agent, String disposition, String type, long size) {
                if (isErp(Uri.parse(url))) {
                    outside(Uri.parse(url), "https"); // 새 설치파일 등은 휴대폰 브라우저가 받음
                } else {
                    say("이 파일은 PC에서 받아 주세요.");
                }
            }
        });
        if (state == null || web.restoreState(state) == null) {
            web.loadUrl(START);
        }
    }

    private static boolean isErp(Uri u) {
        return u != null && "https".equals(u.getScheme()) && HOST.equals(u.getHost()) && (u.getPort() == -1 || u.getPort() == 443);
    }

    private boolean onErp() {
        return web.getUrl() != null && isErp(Uri.parse(web.getUrl()));
    }

    // ───────── 주소 열기 ─────────

    private class Pages extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
            Uri u = r.getUrl();
            String scheme = u.getScheme() == null ? "" : u.getScheme();
            if (!r.isForMainFrame()) {
                return !scheme.equals("https") && !scheme.equals("about") && !scheme.equals("blob") && !scheme.equals("data"); // 주소 검색 창 등
            }
            if (scheme.equals("bperp")) {
                if (onErp()) {
                    ask(u);
                }
                return true;
            }
            if (isErp(u)) {
                return false;
            }
            outside(u, scheme);
            return true;
        }

        @Override
        public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
            if (r.isForMainFrame()) {
                v.loadDataWithBaseURL(null, "<meta name=viewport content='width=device-width'><body style='font-family:sans-serif;background:#0B2F6B;color:#fff;text-align:center;padding:30vh 24px 0;line-height:1.6'>"
                    + "<h2>인터넷에 연결되지 않았습니다</h2><p>와이파이나 데이터를 확인한 뒤 다시 눌러 주세요.</p>"
                    + "<a href='" + START + "' style='display:inline-block;margin-top:16px;padding:14px 32px;border-radius:10px;background:#fff;color:#0B2F6B;font-weight:bold;text-decoration:none'>다시 열기</a>", "text/html", "utf-8", null);
            }
        }

        @Override
        public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) {
            v.destroy();
            open(null);
            return true;
        }
    }

    /** 전화·문자·지도·다른 사이트는 휴대폰의 다른 앱으로 */
    private void outside(Uri u, String scheme) {
        try {
            if (scheme.equals("intent")) {
                Intent i = Intent.parseUri(u.toString(), Intent.URI_INTENT_SCHEME);
                i.addCategory(Intent.CATEGORY_BROWSABLE);
                i.setComponent(null);
                i.setSelector(null);
                startActivity(i);
            } else if (scheme.equals("tel")) {
                startActivity(new Intent(Intent.ACTION_DIAL, u));
            } else if (scheme.equals("sms") || scheme.equals("smsto") || scheme.equals("mailto")) {
                startActivity(new Intent(Intent.ACTION_SENDTO, u));
            } else if (scheme.equals("https") || scheme.equals("http") || scheme.equals("kakaolink") || scheme.equals("kakaotalk")) {
                startActivity(new Intent(Intent.ACTION_VIEW, u).addCategory(Intent.CATEGORY_BROWSABLE));
            }
        } catch (ActivityNotFoundException | java.net.URISyntaxException | SecurityException e) {
            say("열 수 있는 앱이 없습니다.");
        }
    }

    // ───────── ERP 화면의 부탁 ─────────

    private void ask(Uri u) {
        String what = u.getHost() == null ? "" : u.getHost();
        if (what.equals("share")) {
            share(u.getQueryParameter("text"));
        } else if (what.equals("mock")) {
            web.evaluateJavascript("window.bpMock&&window.bpMock(" + isMock() + ")", null);
        } else if (what.equals("print")) {
            print();
        } else if (what.equals("file")) {
            web.evaluateJavascript("(function(){var f=window.bpFile;window.bpFile=null;return f||null})()", new ValueCallback<String>() {
                @Override
                public void onReceiveValue(String json) {
                    save(json);
                }
            });
        }
    }

    private void share(String text) {
        if (text == null || text.isEmpty()) {
            return;
        }
        Intent i = new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text);
        try {
            startActivity(new Intent(i).setPackage("com.kakao.talk")); // 카톡의 채팅방 고르는 화면이 바로 열림
        } catch (ActivityNotFoundException e) {
            startActivity(Intent.createChooser(i, "보내기"));
        }
    }

    /** 방금 받은 위치가 '모의 위치' 앱에서 온 것인지 */
    @SuppressWarnings("deprecation")
    private boolean isMock() {
        LocationManager m = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
        try {
            for (String p : m.getProviders(true)) {
                Location l = m.getLastKnownLocation(p);
                if (l != null && l.isFromMockProvider() && System.currentTimeMillis() - l.getTime() < 120000) {
                    return true;
                }
            }
        } catch (SecurityException e) {
            return false;
        }
        return false;
    }

    private void print() {
        printing = true;
        PrintManager m = (PrintManager) getSystemService(Context.PRINT_SERVICE);
        String name = web.getTitle() == null ? "BP프렌즈 ERP" : web.getTitle();
        m.print(name, web.createPrintDocumentAdapter(name), new PrintAttributes.Builder().setMediaSize(PrintAttributes.MediaSize.ISO_A4).build());
    }

    /** 급여명세서 PDF 등을 휴대폰 다운로드 폴더에 저장하고 엶 */
    private void save(String json) {
        if (Build.VERSION.SDK_INT < 29) {
            say("파일 저장은 안드로이드 10 이상에서 됩니다. PC에서 받아 주세요.");
            return;
        }
        Uri at = null;
        try {
            JSONObject f = new JSONObject(json);
            byte[] data = Base64.decode(f.getString("data"), Base64.DEFAULT);
            String type = f.optString("type");
            if (type.isEmpty()) {
                type = "application/octet-stream";
            }
            ContentValues v = new ContentValues();
            v.put(MediaStore.MediaColumns.DISPLAY_NAME, f.optString("name", "파일").replaceAll("[\\\\/:*?\"<>|]", "_"));
            v.put(MediaStore.MediaColumns.MIME_TYPE, type);
            v.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/BP프렌즈");
            at = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
            OutputStream o = getContentResolver().openOutputStream(at);
            try {
                o.write(data);
            } finally {
                o.close();
            }
            say("다운로드 폴더의 BP프렌즈에 저장했습니다.");
            startActivity(new Intent(Intent.ACTION_VIEW).setDataAndType(at, type).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION));
        } catch (ActivityNotFoundException e) {
            say("저장했습니다. 이 파일을 여는 앱이 없어 다운로드 폴더에서 확인해 주세요.");
        } catch (Exception e) {
            if (at != null) {
                getContentResolver().delete(at, null, null);
            }
            say("파일을 저장하지 못했습니다.");
        }
    }

    // ───────── 위치·사진 ─────────

    private class Chrome extends WebChromeClient {
        @Override
        public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback cb) {
            if (!isErp(Uri.parse(origin))) {
                cb.invoke(origin, false, false);
            } else if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED) {
                cb.invoke(origin, true, false);
            } else {
                geoOrigin = origin;
                geoCallback = cb;
                requestPermissions(new String[]{Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION}, REQ_LOCATION);
            }
        }

        @Override
        public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
            if (fileCallback != null) {
                fileCallback.onReceiveValue(null);
            }
            fileCallback = cb;
            Intent pick = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
                .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, p.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
            boolean image = false;
            List<String> types = new ArrayList<String>();
            for (String a : p.getAcceptTypes()) {
                for (String t : a.split(",")) {
                    image |= t.trim().startsWith("image/");
                    if (t.contains("/")) {
                        types.add(t.trim());
                    }
                }
            }
            if (!types.isEmpty()) {
                pick.putExtra(Intent.EXTRA_MIME_TYPES, types.toArray(new String[0]));
            }
            Intent chooser = Intent.createChooser(pick, image ? "사진 찍기 · 선택" : "파일 선택");
            photo = null;
            if (image && Build.VERSION.SDK_INT >= 29) {
                ContentValues c = new ContentValues();
                c.put(MediaStore.MediaColumns.DISPLAY_NAME, "BP_" + System.currentTimeMillis() + ".jpg");
                c.put(MediaStore.MediaColumns.MIME_TYPE, "image/jpeg");
                photo = getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, c);
                if (photo != null) {
                    Intent cam = new Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, photo)
                        .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    cam.setClipData(ClipData.newRawUri("", photo));
                    chooser.putExtra(Intent.EXTRA_INITIAL_INTENTS, new Intent[]{cam});
                }
            }
            try {
                startActivityForResult(chooser, REQ_FILE);
            } catch (ActivityNotFoundException e) {
                finishFile(null);
            }
            return true;
        }
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] names, int[] results) {
        if (code == REQ_LOCATION && geoCallback != null) {
            boolean ok = false;
            for (int r : results) {
                ok |= r == PackageManager.PERMISSION_GRANTED;
            }
            geoCallback.invoke(geoOrigin, ok, false);
            geoCallback = null;
        }
    }

    @Override
    protected void onActivityResult(int code, int result, Intent data) {
        if (code != REQ_FILE) {
            return;
        }
        List<Uri> list = new ArrayList<Uri>();
        if (result == RESULT_OK) {
            ClipData clip = data == null ? null : data.getClipData();
            if (data != null && data.getData() != null) {
                list.add(data.getData());
            } else if (clip != null) {
                for (int i = 0; i < clip.getItemCount(); i++) {
                    if (clip.getItemAt(i).getUri() != null) {
                        list.add(clip.getItemAt(i).getUri());
                    }
                }
            }
            if (photo != null && (list.isEmpty() || list.contains(photo))) {
                list.clear();
                list.add(photo);
                photo = null; // 찍은 사진은 갤러리에 남김
            }
        }
        finishFile(list.isEmpty() ? null : list.toArray(new Uri[0]));
    }

    private void finishFile(Uri[] files) {
        if (photo != null) {
            getContentResolver().delete(photo, null, null); // 찍지 않은 빈 자리 지움
            photo = null;
        }
        if (fileCallback != null) {
            fileCallback.onReceiveValue(files);
            fileCallback = null;
        }
    }

    // ───────── 뒤로·상태 ─────────

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (!onErp()) {
            moveTaskToBack(true);
            return;
        }
        // 떠 있는 창이 있으면 화면이 스스로 닫고 true 를 돌려줌
        web.evaluateJavascript("!!(window.bpBack&&window.bpBack())", new ValueCallback<String>() {
            @Override
            public void onReceiveValue(String done) {
                if ("true".equals(done)) {
                    return;
                }
                if (web.canGoBack()) {
                    web.goBack();
                } else {
                    moveTaskToBack(true);
                }
            }
        });
    }

    @Override
    protected void onPause() {
        super.onPause();
        web.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
        if (printing) {
            printing = false;
            web.evaluateJavascript("window.dispatchEvent(new Event('afterprint'))", null); // 인쇄용 모양을 화면이 되돌림
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    private void say(String text) {
        Toast.makeText(this, text, Toast.LENGTH_LONG).show();
    }
}
