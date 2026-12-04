# MCPSIM Framework

Gmsh 메시와 자연어로 설명한 물리 문제에서 출발해 해석 카드를 확정하고, DOLFINx 코드를 생성·실행한 뒤 학생용 보고서를 작성하는 웹 애플리케이션입니다.

| 단계 | 역할 |
|---|---|
| [1_HITL](1_HITL/) | 웹에서 메시의 길이 단위와 물리 영역을 확인하고, 정식화·함수공간·물성·경계조건·솔버 및 보고서에 사용할 파생량을 검토합니다. [물리 라이브러리](1_HITL/library/)에는 여섯 물리 유형의 정식화가 들어 있습니다. |
| [2_KG](2_KG/) | 공통 API 지식그래프에서 단계별로 관련 API를 검색하고 연결을 확장합니다. 코더는 메시, 함수공간, 약형식, 경계조건, 풀이, 후처리를 차례로 실행하고 각 미지장을 VTK XML 형식으로 저장합니다. |
| [3_Reporter](3_Reporter/) | 물리 문제, 수치해석 전략, 결과 해석을 설명합니다. 결과 장은 VTU에서 읽은 수치와 여섯 방향의 등치도를 사용하며 승인한 파생량을 함께 다룹니다. 웹 보고서는 한국어·영어·일본어·중국어·독일어 및 LaTeX PDF 내보내기를 지원합니다. |

Card-only, 일반 문서 RAG, KG 코더의 실행 명령과 검색 방식은 [4_Comparison](4_Comparison/)에 정리했습니다.

## 실행

저장소 루트에서 다음 명령을 실행합니다.

```bash
conda env create -f environment.yml
conda activate mcpsim
python main.py --port 7861
```

브라우저에서 [로컬 웹 앱](http://127.0.0.1:7861)을 엽니다. 서버 환경에 정식화에 사용할 `OPENAI_API_KEY`를 설정하고, OpenRouter 모델을 선택하는 경우 `OPENROUTER_API_KEY`도 설정합니다. 세션과 해석 결과는 기본적으로 `data/`에 저장됩니다.

PDF를 생성할 서버에는 XeLaTeX와 xeCJK 패키지, Times New Roman, 맑은 고딕 또는 Noto Sans CJK KR 글꼴이 필요합니다. 보고서 화면에서 PDF와 그림이 포함된 LaTeX 소스를 받을 수 있습니다.
