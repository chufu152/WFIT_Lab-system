package cn.wfit.lab;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.*;
import java.util.function.Function;

public final class Rules {
    public record User(String name, String role) {
        public boolean is(String r) {return role.equals(r);}
        boolean staff() {return is("TEACHER") || is("STUDENT");}
    }
    public static final class Problem extends RuntimeException {
        public final int code;
        public Problem(int code, String text) {super(text); this.code = code;}
    }
    public static void check(boolean ok, int code, String text) {
        if (!ok) throw new Problem(code, text);
    }
    private static void valid(boolean ok, String msg) {check(ok,400,msg);}
    private static void allow(boolean ok) {check(ok,403,"没有此操作权限");}
    private static void free(boolean ok, String msg) {check(ok,409,msg);}
    private static final Set<String> KINDS=Set.of("labs","courses","openings","bookings","checks",
            "reviews","materials","repairs","stocks","training","devices");
    private final User user;
    private final List<Map<String,String>> rows;
    private final Function<String,String> roleOf;
    public Rules(User user,List<Map<String,String>> rows,Function<String,String> roleOf) {
        this.user=user; this.rows=rows; this.roleOf=roleOf;
    }
    private boolean admin(){return user.is("ADMIN");}
    private boolean mine(Map<String,String> r){return user.name.equals(r.get("owner"));}
    private static void kind(String k){check(KINDS.contains(k),404,"模块不存在");}
    public boolean visible(Map<String,String> r) {
        if(admin()) return true;
        return switch(r.get("kind")) {
            case "labs","openings" -> true;
            case "training" -> user.staff();
            case "repairs" -> mine(r) || (user.is("WORKER") && user.name.equals(r.get("worker")));
            case "courses" -> user.is("TEACHER") && user.name.equals(r.get("teacher")) ||
                    user.is("STUDENT") && Arrays.asList(r.get("students").split(",")).contains(user.name);
            case "bookings","materials","reviews" -> mine(r);
            default -> false;
        };
    }
    public Map<String,String> view(Map<String,String> r) {
        var copy=new LinkedHashMap<>(r);
        copy.remove("answer");
        if(user.is("STUDENT")) copy.remove("students");
        return copy;
    }
    public List<Map<String,String>> list(String k){
        kind(k);
        return rows.stream().filter(r->k.equals(r.get("kind")) && visible(r)).map(this::view).toList();
    }
    public Map<String,String> find(String k,String id) {
        kind(k);
        return rows.stream().filter(r->k.equals(r.get("kind")) && id.equals(r.get("id")) && visible(r))
            .findFirst().orElseThrow(()->new Problem(404,"未找到记录"));
    }
    private static String required(Map<String,String> in,String key) {
        String value=in.get(key);
        valid(value!=null && !value.isBlank() && value.length()<=4000,"请检查必填参数 "+key);
        return value.strip();
    }
    private static void copy(Map<String,String> r,Map<String,String> in,String keys) {
        for(String key:keys.split(" ")) r.put(key,required(in,key));
    }
    private static void choice(String v,String... options) {
        valid(Arrays.asList(options).contains(v),"选项无效");
    }
    private static int number(String v,int min) {
        valid(v!=null && v.matches("[0-9]{1,9}") && Integer.parseInt(v)>=min,"请输入有效整数");
        return Integer.parseInt(v);
    }
    private static LocalDateTime time(String v) {
        try {return LocalDateTime.parse(v);}
        catch(Exception e){throw new Problem(400,"请检查日期和时间");}
    }
    private static boolean overlap(Map<String,String> a,Map<String,String> b) {
        return time(a.get("start")).isBefore(time(b.get("end"))) && time(b.get("start")).isBefore(time(a.get("end")));
    }
    private void room(Map<String,String> r, Map<String,String> in) {
        copy(r,in,"lab");
        valid(rows.stream().anyMatch(x->"labs".equals(x.get("kind")) && r.get("lab").equals(x.get("lab"))),"实验室不存在");
    }
    private void slot(Map<String,String> r,Map<String,String> in,String k) {
        room(r,in);
        copy(r,in,"start end semester college");
        var start=time(r.get("start"));
        var end=time(r.get("end"));
        valid(start.isBefore(end),"结束时间必须晚于开始时间");
        boolean opened=false;
        for(var x:rows) {
            if(!r.get("lab").equals(x.get("lab")) || !x.containsKey("start") || !overlap(x,r)) continue;
            boolean window="openings".equals(x.get("kind"));
            if(k.equals("openings")) free(!window,"开放时段重复");
            else if(!window) throw new Problem(409,"该实验室此时段已有课程或预约");
            else if(!start.isBefore(time(x.get("start"))) && !end.isAfter(time(x.get("end")))
                 && x.get("semester").equals(r.get("semester")) && x.get("college").equals(r.get("college"))) opened=true;
        }
        if(k.equals("bookings")) free(opened,"请选择对应学期、学院的开放时段");
    }
    private void lab(Map<String,String> r,Map<String,String> in){
        copy(r,in,"lab location area equipment capacity major type");
        valid(r.get("area").matches("[0-9]{1,7}(\\.[0-9]{1,2})?") &&
            new BigDecimal(r.get("area")).signum()>0,"面积须为正数，最多两位小数");
        number(r.get("capacity"),1);
        free(rows.stream().noneMatch(x->"labs".equals(x.get("kind")) && !x.get("id").equals(r.get("id"))
            && r.get("lab").equalsIgnoreCase(x.get("lab"))),"编号已存在");
    }
    public Map<String,String> create(String k,Map<String,String> in) {
        kind(k);
        var r=new LinkedHashMap<String,String>();
        r.put("kind",k); r.put("id",UUID.randomUUID().toString()); r.put("owner",user.name);
        r.put("created",LocalDateTime.now(java.time.ZoneId.of("Asia/Shanghai")).toString());
        String status=switch(k) {
            case "labs" -> {allow(admin());lab(r,in);yield "在用";}
            case "openings" -> {allow(admin());slot(r,in,k);yield "已开放";}
            case "bookings" -> {allow(user.staff());slot(r,in,k);yield "已预约";}
            case "courses" -> {
                allow(admin() || user.is("TEACHER"));
                slot(r,in,k); copy(r,in,"course");
                r.put("teacher",admin()?required(in,"teacher"):user.name);
                valid("TEACHER".equals(roleOf.apply(r.get("teacher"))),"教师账号不存在");
                String names=Objects.toString(in.get("students"),"").replace('，',',').replaceAll("\\s+","");
                valid(names.length()<=4000,"名单过长");
                if(!names.isEmpty()){
                    for(String student:names.split(","))
                        valid("STUDENT".equals(roleOf.apply(student)),"学生账号不存在");
                }
                r.put("students",names);
                yield "已安排";
            }
            case "checks" -> {allow(admin());room(r,in);yield "待检查";}
            case "reviews" -> {
                allow(user.is("TEACHER"));copy(r,in,"course category filename");
                choice(r.get("category"),"综合性","设计性","创新性");yield "待审核";
            }
            case "materials" -> {
                allow(user.staff());copy(r,in,"course className category filename");
                choice(r.get("category"),"实验报告","实验方案","耗材使用记录");yield "已归档";
            }
            case "repairs" -> {
                allow(user.staff());room(r,in);copy(r,in,"equipment description filename");yield "待派单";
            }
            case "stocks" -> {
                allow(admin());copy(r,in,"name quantity threshold");
                number(r.get("quantity"),0);number(r.get("threshold"),0);
                free(rows.stream().noneMatch(x->r.get("name").equals(x.get("name"))),"耗材已存在，请使用入库");
                yield stockStatus(r);
            }
            case "training" -> {
                allow(admin());copy(r,in,"content question answer");choice(r.get("answer"),"正确","错误");yield "已发布";
            }
            case "devices" -> {
                allow(admin());room(r,in);copy(r,in,"semester college used available");
                valid(number(r.get("used"),0)<=number(r.get("available"),1),"使用量不能超过可用量");
                free(rows.stream().noneMatch(x->"devices".equals(x.get("kind")) &&
                    List.of("lab","semester","college").stream().allMatch(key->r.get(key).equals(x.get(key)))),"该学期实验室已有设备数据");
                yield "已导入";
            }
            default -> throw new Problem(404,"模块不存在");
        };
        r.put("status",status);
        return r;
    }
    private static String stockStatus(Map<String,String> r) {
        return number(r.get("quantity"),0)<=number(r.get("threshold"),0)?"库存预警":"库存正常";
    }
    public Map<String,String> edit(String id,Map<String,String> in) {
        allow(admin());var r=new LinkedHashMap<>(find("labs",id));
        valid(r.get("lab").equals(in.get("lab")),"编号不可变更");lab(r,in);return r;
    }
    public void removable(String k,String id){
        allow(admin() && (k.equals("labs") || k.equals("openings")));
        var r=find(k,id);
        for(var x:rows) {
            if(id.equals(x.get("id")) || !r.get("lab").equals(x.get("lab"))) continue;
            free(!k.equals("labs"),"实验室已有业务记录");
            if("bookings".equals(x.get("kind"))) free(!overlap(x,r),"已有预约，无法撤下");
        }
    }
    private static void state(Map<String,String> r,String expected){
        free(expected.equals(r.get("status")),"记录状态已变更，请刷新");
    }
    public Map<String,String> act(String k,String id,String action,Map<String,String> in){
        var r=new LinkedHashMap<>(find(k,id));
        String next=switch(k+"/"+action) {
            case "checks/inspect" -> {
                allow(admin());state(r,"待检查");copy(r,in,"power device environment");
                boolean hazard=false;
                for(String key:List.of("power","device","environment")) {
                    choice(r.get(key),"正常","隐患");hazard|="隐患".equals(r.get(key));
                }
                if(hazard){copy(r,in,"issue due");time(r.get("due"));}
                yield hazard?"待整改":"已完成";
            }
            case "checks/resolve" -> {allow(admin());state(r,"待整改");copy(r,in,"feedback");yield "已完成";}
            case "reviews/decide" -> {
                allow(admin());state(r,"待审核");copy(r,in,"result feedback");
                choice(r.get("result"),"通过","退回");yield r.get("result");
            }
            case "repairs/assign" -> {
                allow(admin());state(r,"待派单");copy(r,in,"worker");
                valid("WORKER".equals(roleOf.apply(r.get("worker"))),"维修账号不存在");yield "已派单";
            }
            case "repairs/progress","repairs/finish" -> {
                allow(user.is("WORKER") && user.name.equals(r.get("worker")));
                if(action.equals("finish")){
                    state(r,"维修中");copy(r,in,"feedback");yield "已完成";
                }
                free(Set.of("已派单","维修中").contains(r.get("status")),"工单不可更新");
                r.put("progress",required(in,"feedback"));yield "维修中";
            }
            case "stocks/in","stocks/out" -> {
                allow(admin());
                int change=number(required(in,"quantity"),1);
                int qty=number(r.get("quantity"),0)+(action.equals("in")?change:-change);
                free(qty>=0 && qty<=999999999,"库存不足或超出上限");
                r.put("quantity",String.valueOf(qty));yield stockStatus(r);
            }
            case "training/quiz" -> {
                allow(user.staff());String answer=required(in,"answer");choice(answer,"正确","错误");
                yield answer.equals(r.get("answer"))?"通过":"未通过";
            }
            default -> throw new Problem(400,"不支持的操作");
        };
        if(k.equals("training")) return Map.of("result",next);
        r.put("status",next);return r;
    }
}
