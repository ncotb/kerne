// A STEP fixture of loops with nested oriented edges, for step-import's tests and those of the hosts that pass
// repairNestedEdges on (kerne-cli).

// Two unit squares on z = 0 sharing the edge #43 (#2 to #3), whose loops each take, in #43's place, an oriented edge
// of an oriented edge borrowed from the other loop (#61 of #73, #74 of #64), as bug29979_firetherm_12.step does; #43
// is used by no oriented edge. NESTED_EXTRA appends to it.
export const NESTED = `
#1=CARTESIAN_POINT('',(0.,0.,0.));
#2=CARTESIAN_POINT('',(1.,0.,0.));
#3=CARTESIAN_POINT('',(1.,1.,0.));
#4=CARTESIAN_POINT('',(0.,1.,0.));
#5=CARTESIAN_POINT('',(2.,0.,0.));
#6=CARTESIAN_POINT('',(2.,1.,0.));
#11=VERTEX_POINT('',#1);
#12=VERTEX_POINT('',#2);
#13=VERTEX_POINT('',#3);
#14=VERTEX_POINT('',#4);
#15=VERTEX_POINT('',#5);
#16=VERTEX_POINT('',#6);
#20=DIRECTION('',(1.,0.,0.));
#21=DIRECTION('',(0.,1.,0.));
#22=DIRECTION('',(-1.,0.,0.));
#23=DIRECTION('',(0.,-1.,0.));
#24=DIRECTION('',(0.,0.,1.));
#25=VECTOR('',#20,1.);
#26=VECTOR('',#21,1.);
#27=VECTOR('',#22,1.);
#28=VECTOR('',#23,1.);
#31=LINE('',#1,#25);
#32=LINE('',#2,#26);
#33=LINE('',#3,#27);
#34=LINE('',#4,#28);
#35=LINE('',#2,#25);
#36=LINE('',#5,#26);
#37=LINE('',#6,#27);
#42=EDGE_CURVE('',#11,#12,#31,.T.);
#43=EDGE_CURVE('',#12,#13,#32,.T.);
#44=EDGE_CURVE('',#13,#14,#33,.T.);
#45=EDGE_CURVE('',#14,#11,#34,.T.);
#46=EDGE_CURVE('',#12,#15,#35,.T.);
#47=EDGE_CURVE('',#15,#16,#36,.T.);
#48=EDGE_CURVE('',#16,#13,#37,.T.);
#50=AXIS2_PLACEMENT_3D('',#1,#24,#20);
#51=PLANE('',#50);
#60=ORIENTED_EDGE('',*,*,#42,.T.);
#61=ORIENTED_EDGE('',*,*,#73,.T.);
#62=ORIENTED_EDGE('',*,*,#44,.T.);
#63=ORIENTED_EDGE('',*,*,#45,.T.);
#64=EDGE_LOOP('',(#60,#61,#62,#63));
#65=FACE_OUTER_BOUND('',#64,.T.);
#66=ADVANCED_FACE('',(#65),#51,.T.);
#72=ORIENTED_EDGE('',*,*,#46,.T.);
#73=ORIENTED_EDGE('',*,*,#47,.T.);
#74=ORIENTED_EDGE('',*,*,#48,.T.);
#75=ORIENTED_EDGE('',*,*,#63,.F.);
#76=EDGE_LOOP('',(#72,#73,#74,#75));
#77=FACE_OUTER_BOUND('',#76,.T.);
#78=ADVANCED_FACE('',(#77),#51,.T.);
`;

/** NESTED's two faces as one part's open shell, a whole STEP file: the bytes. */
export function nestedFile(): Uint8Array {
  const shell = '#90=OPEN_SHELL(\'\',(#66,#78));\n#91=SHELL_BASED_SURFACE_MODEL(\'\',(#90));\n'
    + '#92=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNIT_ASSIGNED_CONTEXT((#93))REPRESENTATION_CONTEXT(\'\',\'\'));\n'
    + '#93=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));\n'
    + '#94=MANIFOLD_SURFACE_SHAPE_REPRESENTATION(\'\',(#91),#92);\n#100=APPLICATION_CONTEXT(\'\');\n'
    + '#101=PRODUCT_CONTEXT(\'\',#100,\'mechanical\');\n#102=PRODUCT_DEFINITION_CONTEXT(\'\',#100,\'design\');\n'
    + '#103=PRODUCT(\'P\',\'P\',\'\',(#101));\n#104=PRODUCT_DEFINITION_FORMATION(\'\',\'\',#103);\n'
    + '#105=PRODUCT_DEFINITION(\'\',\'\',#104,#102);\n#106=PRODUCT_DEFINITION_SHAPE(\'\',\'\',#105);\n'
    + '#107=SHAPE_DEFINITION_REPRESENTATION(#106,#94);\n';
  return new TextEncoder().encode(`ISO-10303-21;HEADER;FILE_NAME('t.stp','',(''),(''),'','','');`
    + `FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));ENDSEC;DATA;\n${NESTED + shell}\nENDSEC;`
    + 'END-ISO-10303-21;');
}
