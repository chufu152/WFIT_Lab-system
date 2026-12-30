package cn.wfit.lab;

import java.util.*;
import java.nio.charset.StandardCharsets;

public class RulesCheck {
    private static int passed;
    private static void expect(boolean actual,String msg){
        if(!actual)throw new AssertionError(msg);
        System.out.println("PASS "+msg);passed++;
    }
    private static void fail(int code,Runnable op,String msg){
        try{op.run();}catch(Rules.Problem e){expect(e.code==code,msg+" -> "+e.code);return;}
        throw new AssertionError(msg+" was allowed");
    }
    private static Map<String,String> args(String... pairs){
        var map=new HashMap<String,String>();
        for(int i=0;i<pairs.length;i+=2) map.put(pairs[i],pairs[i+1]);
        return map;
    }
    private final List<Map<String,String>> rows=new ArrayList<>();
    private final Map<String,String> roles=Map.of("admin","ADMIN","teacher","TEACHER","student","STUDENT",
            "student2","STUDENT","stu","STUDENT","worker","WORKER","other","WORKER");
    private Rules as(String login,String role){
        return new Rules(new Rules.User(login,role),rows,roles::get);
    }
    private final Rules admin=as("admin","ADMIN"),teacher=as("teacher","TEACHER"),
            student=as("student","STUDENT"),worker=as("worker","WORKER");
    private String add(Rules service,String k,String... values){
        var row=service.create(k,args(values));rows.add(row);return row.get("id");
    }
    private Map<String,String> act(Rules service,String k,String id,String action,String... values){
        var row=service.act(k,id,action,args(values));
        if(row.containsKey("id")) rows.set(rows.indexOf(service.find(k,id)),row);
        return row;
    }
    private Map<String,String> slot(String start,String end){
        return args("start","2027-02-01T"+start,"end","2027-02-01T"+end,"lab","A101",
            "semester","测试学期","college","测试学院","course","模拟课","teacher","teacher","students","student,student2");
    }
    public static void main(String[] unused){new RulesCheck().run();}
    public void run(){
        var lab=args("lab","A101","location","测试楼","area","45.5","capacity","40","equipment","计算机","major","计算机","type","专业");
        var first=admin.create("labs",lab);rows.add(first);
        lab.put("capacity","50");
        expect(admin.edit(first.get("id"),lab).get("capacity").equals("50"),"F01 edit");
        admin.removable("labs",first.get("id"));
        fail(409,()->admin.create("labs",lab),"F01 duplicate");
        lab.put("role","ADMIN");
        fail(403,()->student.create("labs",lab),"A04 role");
        var opening=admin.create("openings",slot("08:00","17:00"));rows.add(opening);
        admin.removable("openings",opening.get("id"));
        expect(student.list("openings").size()==1,"F11 open");
        rows.add(admin.create("courses",slot("09:00","10:00")));
        var badTeacher=slot("13:00","14:00");
        badTeacher.put("teacher","ghost");
        fail(400,()->admin.create("courses",badTeacher),"F02 invalid teacher");
        var badStudent=slot("14:00","15:00");
        badStudent.put("students","student,ghost");
        fail(400,()->admin.create("courses",badStudent),"F02 invalid student");
        expect(student.list("courses").size()==1 && !student.list("courses").get(0).containsKey("students"),"F02 personal timetable");
        expect(as("stu","STUDENT").list("courses").isEmpty(),"F02 exact membership");
        fail(409,()->teacher.create("courses",slot("08:30","09:30")),"F02 overlap");
        fail(409,()->student.create("bookings",slot("09:00","10:00")),"F08 occupied");
        fail(409,()->student.create("bookings",slot("16:00","18:00")),"F08 outside");
        rows.add(student.create("bookings",slot("10:00","11:00")));
        expect(student.list("bookings").size()==1,"F08 adjacent");
        fail(409,()->admin.removable("openings",opening.get("id")),"F11 protected opening");
        fail(409,()->admin.removable("labs",first.get("id")),"F01 referenced lab");
        String check=add(admin,"checks","lab","A101");
        fail(400,()->act(admin,"checks",check,"inspect","power","隐患","device","正常","environment","正常","issue","问题"),"F03 due");
        act(admin,"checks",check,"inspect","power","隐患","device","正常","environment","正常","issue","问题","due","2027-02-01T10:00");
        expect(act(admin,"checks",check,"resolve","feedback","已处理").get("status").equals("已完成"),"F03 closed");
        String review=add(teacher,"reviews","course","测试","category","综合性","filename","proof.pdf");
        fail(403,()->act(teacher,"reviews",review,"decide","result","通过","feedback","自行批准"),"F04 self approval");
        expect(act(admin,"reviews",review,"decide","result","通过","feedback","通过审核").get("status").equals("通过"),"F04 decision");
        fail(409,()->act(admin,"reviews",review,"decide"),"F04 repeat");
        String material=add(student,"materials","course","测试","category","实验报告","filename","test.pdf","className","测试班");
        fail(404,()->as("student2","STUDENT").find("materials",material),"A01 file");
        var file=student.find("materials",material);
        var box=new FileBox(new byte[32]);
        var bytes="%PDF-1.4 SAMPLE".getBytes(StandardCharsets.UTF_8);
        var encrypted=box.pack(file,Base64.getEncoder().encodeToString(bytes));
        expect(!Arrays.equals(bytes,encrypted) && Arrays.equals(bytes,box.unpack(material,encrypted)),"F05 A03 file encryption");
        fail(400,()->box.pack(file,"aW52YWxpZF9maWxl"),"F05 format");
        String repair=add(student,"repairs","lab","A101","equipment","电脑","description","示例","filename","demo.jpg");
        act(admin,"repairs",repair,"assign","worker","worker");
        fail(404,()->act(as("other","WORKER"),"repairs",repair,"progress","feedback","测试"),"F06 worker");
        act(worker,"repairs",repair,"progress","feedback","处理中");
        act(worker,"repairs",repair,"finish","feedback","已修好");
        expect(student.find("repairs",repair).get("status").equals("已完成"),"F06 closed");
        fail(409,()->act(worker,"repairs",repair,"finish","feedback","再次提交"),"E03 duplicate");
        String stock=add(admin,"stocks","name","试纸","quantity","5","threshold","3");
        act(admin,"stocks",stock,"in","quantity","2");
        expect(act(admin,"stocks",stock,"out","quantity","4").get("status").equals("库存预警"),"F09 alert");
        fail(409,()->act(admin,"stocks",stock,"out","quantity","4"),"F09 negative");
        expect(admin.find("stocks",stock).get("quantity").equals("3"),"F09 unchanged");
        String course=add(admin,"training","content","模拟内容","question","模拟判断题","answer","正确");
        expect(!student.list("training").get(0).containsKey("answer"),"F10 hidden answer");
        expect(act(student,"training",course,"quiz","answer","正确").get("result").equals("通过"),"F10 right");
        expect(act(student,"training",course,"quiz","answer","错误").get("result").equals("未通过"),"F10 wrong");
        fail(400,()->add(admin,"devices","lab","A101","semester","测试","college","测试","used","8","available","5"),"F07 invalid");
        System.out.println("Java checks passed: "+passed);
    }
}
