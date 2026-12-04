# 코더 검색 방식 비교

각 폴더의 `run.py`가 해당 방식으로 웹 앱을 시작합니다. 기본 `python main.py`는 KG를 사용합니다.

| 폴더 | 각 단계의 코더가 받는 API 자료 |
|---|---|
| [1_Card-only](1_Card-only/) | API 참고 자료 칸을 비웁니다. 코더는 해당 단계의 확정 카드, 공통 프롬프트, 앞 단계에서 생성한 코드로 작업합니다. |
| [2_RAG](2_RAG/) | 절차 문장마다 저장된 임베딩으로 API 문서 상위 3개를 검색합니다. 같은 단계에서 중복된 문서는 한 번만 포함합니다. |
| [3_KG](3_KG/) | 절차 문장마다 API 상위 3개를 검색하고, 공통 그래프의 이웃과 관련 입출력 정의를 확장해 API 문맥을 구성합니다. |

저장소 루트에서 원하는 명령 **하나**를 실행합니다.

```bash
python 4_Comparison/1_Card-only/run.py --port 7861
python 4_Comparison/2_RAG/run.py --port 7861
python 4_Comparison/3_KG/run.py --port 7861
```

모델을 호출하기 전에 한 단계의 실제 API 자료만 확인하려면 같은 실행기에 `context`와 단계 이름을 전달합니다. Card-only는 이 명령의 출력이 비어 있습니다.

```bash
python 4_Comparison/2_RAG/run.py context weak_form
```

세 방식은 같은 카드와 여섯 단계 프롬프트, 자가수정 절차, VTU 저장기를 공유합니다. 일반 RAG는 [문서 검색기](../2_KG/RAG_comparison/retrieve.py), KG는 [지식그래프 검색기](../2_KG/knowledge_graph/retrieval.py)를 사용합니다. 각 단계에서 실제로 전달한 자료는 실행 기록의 `api_context.txt`에 저장됩니다.

웹 없이 같은 Framework를 가져와 실행하는 배치 작업에서는 작업 환경 변수 `MCPSIM_RETRIEVAL_MODE`를 `card-only`, `rag`, `kg` 중 하나로 지정한 뒤 검색 설정을 생성합니다. 이미 생성한 실행 기록은 저장된 검색 설정을 따릅니다.
