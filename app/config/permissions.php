<?php
/**
 * 역할별 기본 권한. 권한 관리 화면에서 대표가 바꾸면 permission_overrides(032)가 먼저 적용됨 (12-22)
 *
 * 권한 키 규칙: <모듈>.<대상>.<동작>, '*' 와일드카드 지원
 *  transport.dispatch.view / edit / delete
 *  transport.amount.sale   매출 금액 보기    transport.amount.purchase  매입 금액 보기
 *  transport.attachment.upload
 *  transport.rate.edit      운송 단가표 등록·수정
 *  transport.settlement.view / confirm / close
 *  quote.view / edit / delete  견적    quote.cost  견적 원가·손익과 협력사 견적 보기 (견적서에는 안 나감)
 *  quote.unconfirm  확정 견적을 다른 상태로 되돌리기 (12-22 사용자: 대표·수석만)
 *  contract.view 계약 조회 (고객사 단가·계약 구조)    contract.cost  계약 하불 단가·손익 보기
 *  contract.edit 계약 등록·수정 (contract.cost 도 있어야 함)    contract.delete  계약 삭제
 *  settle.view / edit / confirm  협력사 정산본 조회 / 올리기·오차 처리 / 확정 (모두 contract.cost 도 있어야 함)
 *  settle.unconfirm  협력사 정산 확정 해제 (수송 정산과 같게 대표·수석만)
 *  settle.original   올린 정산서 원본 파일 목록·내려받기·삭제 (대표·수석만, 12-31). 받는 분 이름·전화번호·주소가 그대로 들어 있음
 *  extra.write  추가 정산을 단가 없이 등록만. 본인이 등록한 건만 보이고 금액·협력사는 안 보임 (2027-01-02 사용자, 매니저). settle.view + contract.cost 가 있으면 추가 정산 관리 전체가 보임
 *  fault.view / edit  귀책 관리 조회 / 등록·수정 (정산으로 넘기기는 settle.edit + contract.cost). 추가 정산 관리는 settle.view / edit 를 같이 씀
 *  fixed.view / edit  고정비 관리 보기 / 정산서·단가 입력·확정·지급 완료 (12-31)
 *  attendance.view 근태현황 보기 (직원 개인정보)    attendance.edit  시트 연결·파일 올리기·판정 기준
 *  payroll.manage  급여 전부 (전 직원 급여 보기·설정·확정·명세서 보내기)와 도급 관리. 기본은 대표만
 *  payslip.view  급여명세서 메뉴에서 전 직원의 공개한 명세서 보기 (12-28 사용자: 대표·수석). 급여 설정·확정·계좌는 안 보임
 *  crew.view / edit  설치팀 현황(설치팀 정보) 보기 / 등록·수정·사진·전자계약 (새 등록은 master.edit 도)    crew.account  지급 계좌 전체 번호 보기·넣기·고치기와 엑셀의 계좌. 모두 기본은 대표만 (12-30 사용자: 현황과 등록을 나눔)
 *  crew.settle.view / edit / confirm  월 정산·연도별 누계(팀별 지급액) 보기 / 입력 / 확정·풀기·지급 완료
 *  supply.request  비품 요청·도착 확인 (금액은 안 보임)    supply.manage  구매 입력·비용·품목    supply.login  쇼핑몰 아이디·패스워드 보기
 *  supply.force    비품을 사진 없이 강제 완료 (12-31 사용자, 기본은 대표·수석만)
 *  expense.view / edit  지출 관리    profit.view / edit  손익 관리 보기 / 나누는 비율 정하기 (급여가 센터별로 보이므로 기본은 대표만)
 *  inout.view / edit  입출고 관리 보기 / 등록·수정    inout.amount  입출고 단가·금액 보기와 입력. 구글 캘린더 연결은 대표·수석만
 *  master.view / master.edit  (고객사·청구처·수송사·차량·센터)
 *  master.account  거래처 지급 계좌 전체 번호 보기·넣기·고치기 (12-31, 기본은 대표·수석). 직영설치팀 계좌는 crew.account
 *  users.manage
 *
 * 외부 사용자(carrier, customer)는 자기 회사 배차만 조회됩니다 (scope 는 Auth 에서 강제).
 */
return [
    'labels' => [
        'ceo' => '대표',
        'lead' => '수석매니저',
        'senior' => '책임매니저',
        'manager' => '매니저',
        'outsource' => '도급사',
        'worker' => '임시직', // 앱에서 가입한 직원의 처음 직급. 전의 임시권한(worker)과 임시직(temp)을 하나로 합침 (12-30 사용자)
        'carrier' => '협력사',
        'customer' => '고객사',
    ],
    'internal' => ['ceo', 'lead', 'senior', 'manager'], // 도급사·임시직은 권한을 켜 준 때만 내부 직원으로 봄 (Auth::isInternal)
    'roles' => [
        'ceo' => ['*'],
        'lead' => ['transport.*', 'quote.*', 'contract.*', 'settle.*', 'fault.*', 'fixed.*', 'attendance.*', 'payslip.view', 'supply.*', 'inout.*', 'master.*', 'users.manage'],
        'senior' => [
            'transport.dispatch.*', 'transport.amount.*', 'transport.attachment.upload', 'transport.rate.edit',
            'transport.settlement.view', 'transport.settlement.confirm',
            'quote.view', 'quote.edit', 'quote.cost', 'quote.delete',
            'contract.view', 'contract.edit', 'contract.cost',
            'settle.view', 'settle.edit', 'settle.confirm', 'fault.*', 'fixed.*',
            'attendance.view', 'supply.request', 'supply.manage', 'supply.login', 'inout.*',
            'master.view', 'master.edit',
        ],
        'manager' => [
            'transport.dispatch.view', 'transport.dispatch.edit', 'transport.amount.*',
            'transport.attachment.upload', 'quote.view', 'quote.edit', 'quote.cost', 'contract.view', 'extra.write', 'fault.*', 'supply.request', 'inout.*', 'master.view',
        ],
        // 도급사·임시직: 처음에는 본인 출퇴근만. 권한 관리에서 Auth::LIMITED_KEYS 안의 것을 켤 수 있음
        'outsource' => [],
        'worker' => [],
        // 외부: 범위는 개발하면서 사용자와 확정 예정. 현재는 최소 권한.
        'carrier' => [
            'transport.dispatch.view', 'transport.amount.purchase', 'transport.attachment.upload',
        ],
        'customer' => [
            'transport.dispatch.view', 'transport.amount.sale',
        ],
    ],
];
