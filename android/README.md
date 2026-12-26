# 안드로이드 설치 파일 (BP프렌즈 ERP)

ERP 휴대폰 화면(`https://erp.bpfriends.co.kr/erp/`)을 여는 앱입니다. 화면을 고칠 때는 서버만 올리면 되고, 앱은 `android/` 를 고쳤을 때만 새로 만듭니다.

1. `build.sh` 의 `CODE` 를 1 올리고 `NAME` 을 고칩니다. `CODE` 가 같거나 작으면 설치된 앱 위에 덮어 설치되지 않습니다.
2. `ANDROID_JAR=<android.jar> android/build.sh unsigned.apk` (apt: aapt2, zipalign, dalvik-exchange, android-framework-res. android.jar 은 Maven 의 org.robolectric:android-all)
3. 서명 (키는 사용자 PC 의 Windows 인증서 저장소에만 있음. 저장소·채팅에 넣지 않음)
   - `python3 android/sign.py data unsigned.apk cert.cer data.bin`
   - PC 에서 data.bin 을 SHA256 RSA PKCS#1 v1.5 로 서명해 sig.bin 을 받음
   - `python3 android/sign.py join unsigned.apk cert.cer sig.bin out.apk`, `apksigner verify --verbose out.apk`
   - 인증서 지문(SHA-1): ADC9519C16BDCB717042D05EF74D7D33688A764D. 다른 키로 서명하면 직원이 앱을 지우고 다시 설치해야 합니다.
4. `www/download/bpfriends-erp.apk` 를 바꿉니다. 직원 안내 화면은 `www/install.html` 입니다.
