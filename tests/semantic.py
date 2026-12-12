"""Local-only end-to-end test for v0.2, using the configured Qwen embedding server."""

from tempfile import TemporaryDirectory

from smoke import studio


def add(app, name, body):
    raw = (
        '--doc\r\nContent-Disposition: form-data; name="file"; '
        f'filename="{name}"\r\nContent-Type: text/plain\r\n\r\n'
        f'{body}\r\n--doc--\r\n'
    ).encode()
    return app.request('docs',raw,headers={'Content-Type':'multipart/form-data; boundary=doc'})['id']


DOCS = [
    ("登录.txt","请通过注册邮箱重设密码。"),
    ("假期.md","年假申请须提前三个工作日交由部门主管审批。"),
    ("交通.txt","公司可报销因公出差的高铁二等座车票。"),
    ("办公室.txt","访客车辆请停放在园区东侧的地下车库。"),
    ("设备.txt","笔记本电脑损坏后，请联系技术支持部门安排维修。"),
    ("账号.txt","新成员需要管理员发送邀请链接，链接有效期为四十八小时。"),
    ("receipt.md","Reimbursements require submitting a valid invoice to the finance team."),
    ("技术文档.txt","该项目在本地使用 SQLite FTS5 储存全文索引。"),
]
CASES = [
    ("怎样找回登录口令？",0),
    ("休几天带薪假要谁同意？",1),
    ("去外地办公坐动车能买什么等级？",2),
    ("来宾开汽车到哪儿放？",3),
    ("手提计算机坏了找谁修？",4),
    ("同事加入团队的入口什么时候过期？",5),
    ("What proof of purchase do I need for my expenses?",6),
    ("项目使用的数据库是什么？",7)
]


def check(home):
    with studio(home,embedding=True) as app:
        ids=[add(app,*doc) for doc in DOCS]
        app.request("index",{})
        state=app.request("state")
        meta=state['embedding']
        assert meta['available'] and meta['total']==meta['indexed']==len(ids), meta
        results={}
        for mode in ['keyword','semantic','hybrid']:
            results[mode]=[]
            for query,index in CASES:
                hits=app.request('search',dict(query=query,k=3,retrieval=mode))
                results[mode].append(bool(hits and hits[0]['id']==ids[index]))
                print(mode,query,[(h['name'],round(h.get('similarity',0),3)) for h in hits])
            print(mode, 'Top 1',sum(results[mode]),'/',len(CASES))

        assert not results['keyword'][0] and results['semantic'][0] and results['hybrid'][0]
        assert sum(results['hybrid'])>sum(results['keyword'])
        negative='土星的卫星有几颗？'
        assert not app.request('search',dict(query=negative,k=3,retrieval='semantic'))
        for mode in results:
            hits=app.request('search',dict(query='注册邮箱',k=3,retrieval=mode,document_ids=[ids[1]]))
            assert all(h['id']==ids[1] for h in hits)
        flow=dict(state['flows'][1]['flow'],document_ids=[ids[0]],retrieval='hybrid')
        path='flows/'+str(app.request('flows',{'flow':flow})['id'])
        url='published/'+path.split('/')[1]+'/run'
        app.put(path+'/publish',dict(enabled=True,version=1))
        q=dict(question=CASES[0][0])
        result=app.request(url,q)
        assert DOCS[0][1] in result['answer'] and result["hits"][0]["similarity"]>0
        assert add(app,DOCS[0][0],"管理员手动发放一次性密码。")==ids[0]
        app.request("index",{})
        assert DOCS[0][1] not in app.request(url,q)['answer']
        assert app.request("index",{})["indexed"]==0
    with studio(home,embedding=True) as app:
        assert app.request('state')['embedding']['indexed']==len(ids)
        app.request('docs/'+str(ids[0]),method='DELETE')
        assert app.request('state')['embedding']['indexed']==len(ids)-1
        app.request(url,q,status=502)
        assert '删除' in app.request(path+'/run',q)['error']
        assert DOCS[0][1] in app.request('runs/'+str(result['id']))['answer']
    with studio(home) as app:
        assert not app.request('state')['embedding']['enabled']
        app.request('search',dict(query='审批',k=2,retrieval='semantic'),status=400)
        assert app.request('search',dict(query='审批',k=2))[0]['id']==ids[1]


if __name__=='__main__':
    if not __debug__:
        raise SystemExit("Run without -O")
    with TemporaryDirectory(prefix='forgemind-embed-') as home:
        check(home)
    print("PASS: local semantic search, hybrid ranks, document scope, refresh and restart")
