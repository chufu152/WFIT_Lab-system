-- Only for an empty isolated wfit_capacity database with the app schema and four test identities.
CREATE TEMPORARY TABLE seed_seq (n INT PRIMARY KEY);
SET SESSION cte_max_recursion_depth=100001;
INSERT INTO seed_seq WITH RECURSIVE seq AS (SELECT 1 n UNION ALL SELECT n+1 FROM seq WHERE n<100000) SELECT n FROM seq;
START TRANSACTION;
INSERT INTO lab_account(username,password_hash,role_name)
SELECT CONCAT('person',n), 'disabled-fixture', IF(n<=200,'TEACHER','STUDENT') FROM seed_seq WHERE n<=5000;
INSERT INTO lab_record(id,kind,owner_name,state_name,payload)
SELECT id,k,actor,st,JSON_MERGE_PATCH(
 JSON_OBJECT('id',id,'kind',k,'owner',actor,'status',st,'created','2026-09-01T09:00'),
 CASE k
 WHEN 'labs' THEN JSON_OBJECT('lab',room,'location','模拟教学楼','type','专业','major','计算机','capacity','40','area','90','equipment','计算机')
 WHEN 'stocks' THEN JSON_OBJECT('name',CONCAT('耗材',n),'quantity','1000','threshold','50')
 WHEN 'materials' THEN JSON_OBJECT('course',CONCAT('课程',MOD(n,120)),'category','实验报告','className',CONCAT('班级',MOD(n,100)),'filename',CONCAT(n,'.pdf'))
 ELSE JSON_MERGE_PATCH(JSON_OBJECT('lab',room,'semester','2026秋','college',CONCAT('学院',MOD(n,5)),
 'start',DATE_FORMAT(t,'%Y-%m-%dT%H:%i'),'end',DATE_FORMAT(t+INTERVAL 1 HOUR,'%Y-%m-%dT%H:%i')),
 IF(k='courses',JSON_OBJECT('course',CONCAT('课程',MOD(n,120)),'teacher',actor,'students',CONCAT('person',201+MOD(n,4800))),JSON_OBJECT())) END)
FROM (SELECT n,CONCAT('fixture-',LPAD(n,6,'0')) id,CONCAT('A',LPAD(1+MOD(n-1,100),3,'0')) room,
 CASE WHEN n<=100 THEN 'labs' WHEN n<=1100 THEN 'stocks' WHEN n<=51100 THEN 'materials' WHEN n<=81100 THEN 'courses' ELSE 'bookings' END k,
 CASE WHEN n<=100 THEN '在用' WHEN n<=1100 THEN '库存正常' WHEN n<=51100 THEN '已归档' WHEN n<=81100 THEN '已安排' ELSE '已预约' END st,
 CASE WHEN n<=1100 THEN 'admin' WHEN n>51100 AND n<=81100 THEN CONCAT('person',1+MOD(n,200)) ELSE CONCAT('person',201+MOD(n,4800)) END actor,
 TIMESTAMP('2026-09-01 08:00:00') + INTERVAL (FLOOR((n-51101)/800)) DAY + INTERVAL (MOD(FLOOR((n-51101)/100),8)) HOUR t
 FROM seed_seq) AS seed;
COMMIT;
SELECT kind,COUNT(*) FROM lab_record GROUP BY kind;
