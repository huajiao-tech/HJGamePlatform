// Host-test fixtures come from the actual authority Service, never a second physics model.
#include "test_support.hpp"
#include "billiards/practice.h"
#include "billiards/pocket_geometry.hpp"
#include <google/protobuf/util/json_util.h>
#include <cstdio>
#include <cstdlib>
#include <unistd.h>
namespace wp=billiards::worker::v1;
std::string json(const google::protobuf::Message& value){std::string out;google::protobuf::util::JsonPrintOptions options;options.always_print_fields_with_no_presence=true;if(!google::protobuf::util::MessageToJsonString(value,&out,options).ok())std::exit(2);return out;}
int main(){
 FILE* output=fdopen(dup(STDOUT_FILENO),"w");if(!output||dup2(STDERR_FILENO,STDOUT_FILENO)<0)return 3;
 billiards::compute::Service service;auto initial=worker_test::initial(service);
 std::fprintf(output,"{\"simulationId\":\"%s\",\"authority\":\"actual Worker Service\",\"shots\":[",practice_simulation_id());
 for(int example=0;example<6;example++){
  wp::ExecuteRequest q;q.set_match_id("m-11111111111111111111111111111111");q.set_operation_id("fixture");q.set_turn_id(1);q.set_expected_version(initial.state_version());q.set_actor(0);*q.mutable_before()=initial;
  auto*s=q.mutable_shot();s->set_dy(1);s->set_power(example==2?.65:1);s->set_top(example==1?.4:0);s->set_side(example==1?-.3:0);
  if(example==2||example==4)q.mutable_before()->mutable_rules()->set_breaking(false);
  if(example==5){s->set_dx(.04);s->set_top(.2);s->set_side(-.1);s->set_power(.75);}
  wp::ExecuteResponse trajectory;if(!service.Execute(nullptr,&q,&trajectory).ok())return 1;
  std::fprintf(output,"%s{\"example\":%d,\"shot\":%s,\"before\":%s,\"trajectory\":%s}",example?",":"",example,json(q.shot()).c_str(),json(q.before()).c_str(),json(trajectory).c_str());
 }
 std::fprintf(output,"]}\n");std::fclose(output);
}
