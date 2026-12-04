"use client";
import{useCallback,useState,type Dispatch,type SetStateAction}from"react";

/* A list's filters, search and tab, kept for the browser tab: a refresh, or the back
   button returning to the list, finds them as they were left instead of starting over.
   Kept in sessionStorage, so they last while the tab is open and never reach the server
   or another person. Signing out clears them. */

const PREFIX="cmg.view.";

function read<T>(key:string,initial:T):T{
  try{
    const raw=window.sessionStorage.getItem(PREFIX+key);
    if(raw!=null)return JSON.parse(raw) as T;
  }catch{/* storage blocked or unreadable: start from the default */}
  return initial}

function write<T>(key:string,value:T,initial:T){
  try{
    const json=JSON.stringify(value);
    if(json===JSON.stringify(initial))window.sessionStorage.removeItem(PREFIX+key);
    else window.sessionStorage.setItem(PREFIX+key,json);
  }catch{/* storage full or blocked: the value still works for this visit */}}

/** useState that the tab remembers under `key`. A changed key reads that key's value. */
export function useRemembered<T>(key:string,initial:T):[T,Dispatch<SetStateAction<T>>]{
  const[state,setState]=useState(()=>({key,value:read(key,initial)}));
  let current=state;
  if(state.key!==key){current={key,value:read(key,initial)};setState(current)}
  const value=current.value;
  const set=useCallback<Dispatch<SetStateAction<T>>>(next=>{
    setState(s=>{
      const v=typeof next==="function"?(next as (p:T)=>T)(s.value):next;
      write(key,v,initial);
      return{key,value:v}})},
  // the default is a literal at every call, so its first value is the one that counts
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [key]);
  return[value,set]}

/** Forget every remembered filter - on signing out, so the next person starts clean. */
export function clearRemembered(){
  try{
    const s=window.sessionStorage;
    for(let i=s.length-1;i>=0;i--){const k=s.key(i);if(k?.startsWith(PREFIX))s.removeItem(k)}
  }catch{/* nothing to clear */}}
