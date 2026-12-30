package cn.wfit.lab;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.*;

// Test fixture. The process owns a disposable store and uses the application's rules.
public class Preview {
    private final List<Map<String,String>> rows=new ArrayList<>();
    private final Map<String,byte[]> files=new HashMap<>();
    private final FileBox box;
    private Preview(){
        byte[] key=new byte[32];new SecureRandom().nextBytes(key);box=new FileBox(key);
    }
    private static final Map<String,String> roles=Map.of(
        "admin","ADMIN","teacher","TEACHER","worker","WORKER","student","STUDENT");
    private static String unpack(String v){
        return new String(Base64.getDecoder().decode(v),StandardCharsets.UTF_8);
    }
    private static String pack(String v){
        return Base64.getEncoder().encodeToString(v.getBytes(StandardCharsets.UTF_8));
    }
    private static String encode(Map<String,String> row){
        var data=new StringJoiner(",");
        row.forEach((k,v)->data.add(pack(k)+":"+pack(v)));return data.toString();
    }
    private String run(String input){
        String[] parts=input.split("\\t",-1);
        String actor=parts[0],method=parts[1];
        String[] path=parts[2].split("/");
        String kind=path[0];
        var body=new HashMap<String,String>();
        for(int i=3;i<parts.length;i+=2)body.put(unpack(parts[i]),unpack(parts[i+1]));
        var engine=new Rules(new Rules.User(actor,roles.get(actor)),rows,"worker"::equals);
        if(method.equals("GET") && path.length==1){
            var results=new StringJoiner(";");
            engine.list(kind).forEach(r->results.add(encode(r)));
            return "200 list "+results;
        }
        if(method.equals("POST") && path.length==1){
            var row=engine.create(kind,body);
            if(row.containsKey("filename")) files.put(row.get("id"),box.pack(row,body.get("attachment")));
            rows.add(0,row);
            return "200 row "+encode(engine.view(row));
        }
        if(path.length<2)throw new Rules.Problem(404,"未找到路径");
        String id=path[1];
        if(method.equals("DELETE") && path.length==2){
            engine.removable(kind,id);rows.remove(engine.find(kind,id));return "204 empty ";
        }
        var before=engine.find(kind,id);
        if(method.equals("GET") && path.length==3 && path[2].equals("file") && files.containsKey(id))
            return "200 file "+Base64.getEncoder().encodeToString(box.unpack(id,files.get(id)));
        Map<String,String> after;
        if(method.equals("PUT") && kind.equals("labs") && path.length==2)after=engine.edit(id,body);
        else if(method.equals("POST") && path.length==4 && path[2].equals("actions"))after=engine.act(kind,id,path[3],body);
        else throw new Rules.Problem(404,"未找到路径");
        if(after.containsKey("id"))rows.set(rows.indexOf(before),after);
        return "200 row "+encode(engine.view(after));
    }
    public static void main(String[] args)throws IOException{
        var app=new Preview();
        var input=new BufferedReader(new InputStreamReader(System.in,StandardCharsets.US_ASCII));
        for(String line;(line=input.readLine())!=null;){
            try{System.out.println(app.run(line));}
            catch(Rules.Problem e){System.out.println(e.code+" error "+pack(e.getMessage()));}
            catch(RuntimeException e){System.out.println("500 error "+pack("演示处理失败"));}
        }
    }
}
