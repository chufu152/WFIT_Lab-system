package cn.wfit.lab;

import java.io.*;
import java.security.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.zip.*;
import javax.crypto.Cipher;
import javax.crypto.spec.*;

public final class FileBox {
    private final SecretKeySpec key;
    private final SecureRandom random=new SecureRandom();
    public FileBox(byte[] bytes) {
        if(bytes.length!=32) throw new IllegalArgumentException("文件密钥长度错误");
        key=new SecretKeySpec(bytes,"AES");
    }
    private static boolean docx(byte[] data) {
        try(var zip=new ZipInputStream(new ByteArrayInputStream(data))) {
            boolean doc=false,types=false;
            byte[] buf=new byte[8192];
            int total=0,count=0;
            for(ZipEntry z;(z=zip.getNextEntry())!=null;) {
                if(++count>1000) return false;
                for(int n;(n=zip.read(buf))!=-1;) if((total+=n)>25*1024*1024) return false;
                doc|=z.getName().equals("word/document.xml");
                types|=z.getName().equals("[Content_Types].xml");
            }
            return doc && types;
        } catch(IOException|IllegalArgumentException e){return false;}
    }
    public byte[] pack(Map<String,String> r,String encoded){
        String name=r.get("filename").toLowerCase(Locale.ROOT);
        Rules.check(name.length()<=160 && !name.matches("(?s).*[\\p{Cntrl}/\\\\].*"),400,"文件名无效");
        Rules.check(encoded!=null && encoded.length()<=6990508,400,"请上传 5 MiB 内的文件");
        byte[] data;
        try {data=Base64.getDecoder().decode(encoded);}
        catch(IllegalArgumentException e){throw new Rules.Problem(400,"附件编码错误");}
        Rules.check(data.length>8 && data.length<=5242880,400,"附件大小无效");
        String head=HexFormat.of().formatHex(data,0,8);
        boolean photo=(name.endsWith(".png") && head.equals("89504e470d0a1a0a")) ||
                ((name.endsWith(".jpg") || name.endsWith(".jpeg")) && head.startsWith("ffd8ff"));
        boolean document=!r.get("kind").equals("repairs") &&
            ((name.endsWith(".pdf") && head.startsWith("255044462d")) || (name.endsWith(".docx") && docx(data)));
        Rules.check(photo || document,400,"文件格式不符合要求");
        byte[] iv=new byte[12];random.nextBytes(iv);
        byte[] body=crypt(Cipher.ENCRYPT_MODE,r.get("id"),iv,data);
        byte[] output=Arrays.copyOf(iv,12+body.length);
        System.arraycopy(body,0,output,12,body.length);
        return output;
    }
    public byte[] unpack(String id,byte[] data) {
        return crypt(Cipher.DECRYPT_MODE,id,Arrays.copyOf(data,12),Arrays.copyOfRange(data,12,data.length));
    }
    private byte[] crypt(int mode,String id,byte[] iv,byte[] data) {
        try {
            Cipher c=Cipher.getInstance("AES/GCM/NoPadding");
            c.init(mode,key,new GCMParameterSpec(128,iv));
            c.updateAAD(id.getBytes(StandardCharsets.UTF_8));
            return c.doFinal(data);
        } catch(GeneralSecurityException ex){throw new IllegalStateException("附件处理失败",ex);}
    }
}
