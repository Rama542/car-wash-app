import jwt from 'jsonwebtoken';
export function requireAuth(...roles) { return (req,res,next)=>{ try { const token=req.headers.authorization?.replace('Bearer ',''); const user=jwt.verify(token,process.env.JWT_SECRET); if(roles.length&&!roles.includes(user.role)) return res.status(403).json({error:'Forbidden'}); req.user=user; next(); } catch { res.status(401).json({error:'Authentication required'}); } }; }
export const tokenFor=(payload,expiresIn)=>jwt.sign(payload,process.env.JWT_SECRET,{expiresIn});
