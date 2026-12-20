# Kova 独立验收

- PASS A1 ver.json chkVer empty
- PASS A1 server_root files=199
- PASS A2 one-command server starts
- PASS A2 /health
- PASS A3 ver.json byte-identical
- PASS A3 config bin served
- PASS A3 remote config reachable
- PASS A3 xkclubimg reachable
- PASS A4 ip/addr shape
- PASS A4 serversV15 structure
- PASS A4 serversV15 local ws
- PASS A4 notices data[]
- PASS A4 bad sign rejected
- PASS A5 10006 s2e3q=39 k2e3y=22
- PASS A6 10002 heartbeat
- PASS A6 10000 login c2o3de=1 + ver=93
- PASS A6 10000 role list empty for new account
- PASS A6 10004 create role c2o3de=1 + id
- PASS A6 11716 create confirm
- PASS A7 10005 enter c2o3de!=0
- PASS A7 10003 server push t2i3me/o2p3en_time
- PASS C1 main-city first round all respond
- PASS C2-C5 empty-arg protocol samples answered
- PASS B5 unregistered id doesn't break session
- PASS B5 malformed frame tolerated
- PASS No SC decode errors during session
- PASS A10 role persists after restart

总计 27 PASS / 0 FAIL
