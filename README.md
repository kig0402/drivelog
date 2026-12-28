# 드라이브로그 (DriveLog)

삼성 갤럭시 S25(안드로이드 15+)용 개인 자동차 주행기록 앱입니다.  
Capacitor 기반 안드로이드 네이티브 프로젝트로 구성되어 있으며, 차량 블루투스 연결/해제를 네이티브 `BroadcastReceiver` + `Foreground Service(START_STICKY)`로 감지해 앱이 꺼진 상태에서도 자동으로 GPS 주행 경로를 기록하고 Firebase에 동기화합니다.

## 주요 기능
- **차량 블루투스 자동 주행 기록**: `ACL_CONNECTED` / `ACL_DISCONNECTED` 네이티브 감지 → 백그라운드 GPS 수집 및 자동 종료·Firebase 저장
- **백그라운드 정차 알림**: 차량 블루투스 주행 중 주유소·정비소·세차장에 정차하면 앱이 꺼져 있어도 네이티브 서비스가 감지해 `IMPORTANCE_HIGH` 상단 알림을 띄우고, 탭하면 해당 장소명으로 주유/정비/세차 입력 모달을 바로 연다. (15분 쿨다운을 웹과 공유)
- **카드 결제·RCS 알림 자동 인식**: 알림 접근 권한으로 카드 승인 문자·삼성 메시지 RCS 알림(`EXTRA_MESSAGES` 포함)에서 결제 금액(`40,000원 사용`, `총누적` 제외)과 실제 가맹점명(`우리들주유소`)을 추출해 주유·정비·세차·하이패스·주차 지출로 자동 기록
- **2단계 GPS 노이즈 제거 및 경로 보정**:
  1. 수집 단계: 정확도 25m 초과, 저속(3km/h 미만) 제자리 떨림, 비정상 급이동(200km/h 초과) 실시간 필터링
  2. 표시/저장 단계: Despike + 2D Kalman Filter + Douglas-Peucker 단순화 + **OSRM Match API 도로 스냅**(실패/오프라인 시 자체 보정 경로 자동 폴백)
- **하단 3개 탭**:
  - **오늘**: 오늘 주행 카드(시간/소요시간/거리/평균·최고속도/출발·도착지), 장소 별칭 수정(반경 150m 자동 기억), 하단 카카오맵
  - **캘린더**: [캘린더 뷰] / [목록 뷰(Agenda)] 전환 + 선택한 단일 주행 경로 표시
  - **통계**: [일별] / [주간별] / [월별] 요약 카드 + **누적 주행 경로 중첩 히트맵 지도**(반투명 중첩 & `LatLngBounds` 자동 맞춤)
- **Firebase 실시간 동기화**: 기존 앱(`harutodo-bf5c7`)과 동일 계정 사용, `haru_users/{uid}/drivelog_trips` 전용 컬렉션 분리
- **테마 & 데이터 관리**: 갤럭시 시스템 주간/야간 자동 전환(`prefers-color-scheme`) + 수동 테마, JSON 백업/복원, GPX 불러오기, 수동 주행 시작/종료

## GitHub Actions 자동 APK 빌드
코드를 GitHub 저장소(`main` 또는 `master` 브랜치)에 푸시하면 `.github/workflows/build-apk.yml`이 자동 실행됩니다.
1. GitHub 저장소의 **Actions** 탭 → **Build DriveLog Android APK** 워크플로우 선택
2. 완료된 실행 화면 하단 **Artifacts**에서 **`drivelog-android-apk`**(`drivelog-debug.apk`) 다운로드 후 갤럭시 S25에 설치

## 카카오맵 WebView 플랫폼 등록 (필수)
`capacitor.config.json`이 `https://drivelog.app`으로 설정되어 있습니다.
1. [카카오 개발자 콘솔](https://developers.kakao.com) → 기존 앱 선택
2. **앱 설정 → 플랫폼 → Web → 사이트 도메인**에 아래 주소 추가:
   ```
   https://drivelog.app
   ```

## 갤럭시 S25 (Android 15+) 초기 설정
앱 설치 후 우측 상단 **⚙️ 설정**에서 순서대로 진행하세요.
1. **1. 기본 권한 요청**: 위치(정확한 위치), 근처 기기(블루투스), 알림 허용
2. **2. 위치 '항상 허용'**: 백그라운드 GPS 수집을 위해 '항상 허용' 선택
3. **3. 배터리 제한 해제**: 배터리 사용량을 **제한 없음**으로 설정
4. **차량 블루투스 지정**: [페어링 목록 불러오기]에서 본인 차량 블루투스 선택
